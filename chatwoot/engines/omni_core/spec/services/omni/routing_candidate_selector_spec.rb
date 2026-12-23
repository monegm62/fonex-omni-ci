# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Omni::RoutingCandidateSelector is exercised through Omni::RoutingEngine#assign_next_agent!,
# the only caller of its claim. Two workers assigning two different queued conversations at the
# same moment must not both pass the cap check for the same agent.
RSpec.describe Omni::RoutingCandidateSelector do
  # Each thread needs its own committed view of the database and its own row locks.
  self.use_transactional_tests = false

  let!(:workspace) { Account.create!(name: 'Acme Cap Race Spec') }
  let!(:channel_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Cap Race Webchat', tag: 'cap_race_web' })
  end
  let!(:agent) do
    user = User.create!(email: "cap.race.#{SecureRandom.hex(4)}@demo.local", name: 'Cap Agent', display_name: 'Cap Agent',
                        password: "TestPass1!#{SecureRandom.hex(6)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    Omni::WorkspaceMembership.create!(account: workspace, user: user, role: 'agent')
    user
  end

  after do
    perform_enqueued_jobs(only: [ActiveRecord::DestroyAssociationAsyncJob, ActiveStorage::PurgeJob]) do
      workspace.conversations.destroy_all
      workspace.contacts.destroy_all
      workspace.inboxes.destroy_all
      workspace.destroy!
      agent.destroy!
    end
  end

  def queued_entry(workgroup, name)
    contact = Contact.create!(account: workspace, name: name)
    contact_inbox = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    conversation = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact, contact_inbox: contact_inbox)
    Omni::QueueEntry.create!(account: workspace, conversation: conversation, workgroup: workgroup, status: 'queued',
                             priority: 5, enqueued_at: Time.current)
  end

  it 'never gives an agent at its cap one more conversation when two assignments race' do
    workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Cap Race WG', priority: 5, max_concurrent_conversations: 1, member_ids: [agent.id] }
    )
    # Ready before anything is queued, so the Ready transition has nothing to drain.
    Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')
    entries = [queued_entry(workgroup, 'Race Customer 1'), queued_entry(workgroup, 'Race Customer 2')]

    barrier = Concurrent::CyclicBarrier.new(2)
    errors = Concurrent::Array.new
    threads = entries.map do |entry|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          barrier.wait
          Omni::RoutingEngine.new(account: workspace).assign_next_agent!(entry)
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)

    expect(errors).to be_empty
    expect(Conversation.where(account_id: workspace.id, status: :open, assignee_id: agent.id).count).to eq(1)
    expect(entries.map { |entry| entry.reload.status }).to contain_exactly('assigned', 'queued')
  end
end
