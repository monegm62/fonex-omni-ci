# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Faults the team met in its old system, as acceptance tests (build plan, annex B). A5: "one agent of six is ready, 327 wait,
# and the longest wait is 2,257 hours". The other two, A2 and A9, are in room-subscription.test.ts and agent_release_spec.rb.
RSpec.describe 'Acceptance of phase 13: the monitor says the truth about a queue', type: :request do
  let(:company) { Account.create!(name: 'Queue Truth Demo') }
  let(:channel) { Omni::ChannelProvisioner.new(account: company).create!(kind: 'webchat', attrs: { name: 'Web', tag: 'web' }) }
  let(:people) { %w[admin agent agent].each_with_index.map { |role, i| person("queue#{i}@demo.local", role) } }
  let(:group) do
    Omni::WorkgroupManager.new(account: company).create!(attrs: { name: 'Sales', priority: 1, member_ids: people.drop(1).map(&:id) })
  end

  def person(email, role)
    user = Omni::UserProvisioner.find_or_create!(email: email, name: 'Queue Person')
    Omni::WorkspaceMembership.create!(account: company, user: user, role: role)
    AccountUser.create!(account: company, user: user, role: role == 'admin' ? 'administrator' : 'agent')
    user
  end

  def waiting(since:, status: :open)
    contact = company.contacts.create!(name: 'Visitor')
    link = ContactInbox.create!(contact: contact, inbox: channel.inbox, source_id: SecureRandom.uuid)
    talk = Conversation.create!(account: company, inbox: channel.inbox, contact: contact, contact_inbox: link)
    Omni::QueueEntry.where(conversation_id: talk.id).delete_all
    talk.update_columns(status: status, waiting_since: since, created_at: since, assignee_id: nil)
    Omni::QueueEntry.create!(account: company, conversation: talk, workgroup: group, status: 'queued', priority: 1, enqueued_at: since)
    talk
  end

  def row
    token = OmniJwtTestHelper.build_token('sub' => 'sub-queue', 'email' => people.first.email, 'name' => 'Queue Person')
    get '/api/omni/v1/monitor/workgroups', headers: { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => company.id.to_s }
    response.parsed_body.fetch('workgroups').find { |found| found['id'] == group.id }
  end

  it 'counts the ready people, and an old row of the queue whose chat has ended does not make the longest wait' do
    Omni::AgentStateService.new(account: company).transition!(user: people.second, state: 'ready')
    waiting(since: 94.days.ago, status: :resolved)
    waiting(since: 5.minutes.ago)

    expect(row).to include('ready_members' => 1, 'total_members' => 2, 'queued' => 1)
    expect(row['longest_wait_sec']).to be_between(290, 400)
  end
end
