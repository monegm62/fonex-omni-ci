# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 8 S5: SYSTEM_EVENT of design 8.3, the Handover Timeout and the idempotency purge.
RSpec.describe Omni::FlowEvents do
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  let!(:workspace) { Account.create!(name: 'Acme Flow Events') }
  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Events Web', tag: 'events_web' })
  end
  let!(:support) do
    Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
  end

  around do |example|
    with_modified_env(OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'events-flows-secret', OMNI_FLOWS_URL: 'http://omni-flows.test') { example.run }
  end

  def activate!(timeout: 0)
    Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true, handover_timeout_sec: timeout)
  end

  def create_conversation
    inbox = web_channel.inbox
    contact = Contact.create!(account: workspace, name: 'Mona Fake')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link)
  end

  def hand_over!(conversation)
    Omni::RoutingEngine.new(account: workspace).route_conversation!(conversation, workgroup: support)
    Omni::ConversationEvent.record!(account: workspace, conversation: conversation, event_type: 'bot_handover', summary: 'Handover')
  end

  def event_job(name)
    have_enqueued_job(Omni::FlowEventJob).with(workspace.id, hash_including('event' => name))
  end

  it 'says when the event happened, not when it was delivered' do
    activate!
    conversation = create_conversation

    freeze_time do
      expect { conversation.resolved! }.to have_enqueued_job(Omni::FlowEventJob)
        .with(workspace.id, hash_including('event' => 'conversation_resolved', 'occurred_at' => Time.now.utc.iso8601(3)))
    end
  end

  it 'queues nothing for a workspace without an active flow' do
    expect { create_conversation.resolved! }.not_to have_enqueued_job(Omni::FlowEventJob)
  end

  it 'announces a new conversation, its resolve and its auto close' do
    activate!
    conversation = nil
    expect { conversation = create_conversation }.to event_job('conversation_created')
    expect { conversation.resolved! }.to event_job('conversation_resolved')

    stale = create_conversation
    stale.update_columns(last_activity_at: 42.days.ago, waiting_since: nil)
    workspace.update!(auto_resolve_after: 14_400)
    expect { Conversations::ResolutionJob.perform_now(account: workspace) }.to event_job('conversation_auto_closed')
  end

  it 'announces a bot handover and starts the Handover Timeout' do
    activate!(timeout: 120)
    conversation = create_conversation

    expect { hand_over!(conversation) }.to event_job('bot_handover').and have_enqueued_job(Omni::FlowHandoverTimeoutJob)
  end

  it 'announces the timeout only while the conversation still waits' do
    activate!(timeout: 120)
    conversation = create_conversation
    hand_over!(conversation)
    entry = Omni::QueueEntry.find_by!(conversation_id: conversation.id)

    expect { Omni::FlowHandoverTimeoutJob.perform_now(workspace.id, entry.id) }.to event_job('handover_timeout')
    entry.update!(status: 'assigned')
    expect { Omni::FlowHandoverTimeoutJob.perform_now(workspace.id, entry.id) }.not_to have_enqueued_job(Omni::FlowEventJob)
  end

  it 'posts the event to omni-flows signed with the flows secret' do
    stub = stub_request(:post, 'http://omni-flows.test/internal/v1/events').with do |request|
      token = request.headers['Authorization'].delete_prefix('Bearer ')
      Omni::ServiceToken.verify(token, issuer: 'omni-core', audience: 'omni-flows', secret: 'events-flows-secret') &&
        JSON.parse(request.body)['account_id'] == workspace.id
    end.to_return(status: 202)

    Omni::FlowEventJob.perform_now(workspace.id, { 'event' => 'bot_handover', 'event_id' => 'e1' })

    expect(stub).to have_been_requested
  end

  it 'purges idempotency keys older than a week' do
    old = Omni::FlowRequest.create!(account_id: workspace.id, kind: 'batch', key: 'old', created_at: 8.days.ago)
    fresh = Omni::FlowRequest.create!(account_id: workspace.id, kind: 'batch', key: 'new')

    Omni::PurgeFlowRequestsJob.perform_now

    expect(Omni::FlowRequest.where(id: [old.id, fresh.id])).to contain_exactly(fresh)
  end
end
