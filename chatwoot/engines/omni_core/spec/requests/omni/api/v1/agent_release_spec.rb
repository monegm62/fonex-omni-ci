# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Field feedback A4/A7: an agent who goes Offline (or is marked
# Disconnected) must not keep open conversations.
RSpec.describe 'Omni API v1 — releasing an agent\'s conversations', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Release Demo') }
  let!(:web_channel) { Channel::WebWidget.create!(account: workspace, website_url: 'https://release.example.test') }
  let!(:inbox) { Inbox.create!(account: workspace, name: 'Release Webchat', channel: web_channel) }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, name:)
    token = OmniJwtTestHelper.build_token('sub' => "sub-#{email}", 'email' => email, 'name' => name,
                                          'omni_roles' => ["omni_#{role}"])
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def create_conv(name, assignee:)
    contact = Contact.create!(account: workspace, name: name, email: "#{SecureRandom.hex(4)}@example.test")
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                         assignee: assignee, status: :open)
  end

  it 'asks for confirmation, then gives the open conversations back to the queue' do
    admin, = provision_user(role: 'admin', email: 'rel.adm@demo.local', name: 'Release Admin')
    leaving, leaving_h = provision_user(role: 'agent', email: 'rel.one@demo.local', name: 'Leaving Agent')
    staying, staying_h = provision_user(role: 'agent', email: 'rel.two@demo.local', name: 'Staying Agent')
    workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Release Desk', priority: 1, member_ids: [leaving.id, staying.id] }, actor: admin
    )
    Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: workgroup, name: 'Release Rule')
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: leaving_h, as: :json
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: staying_h, as: :json
    conversation = create_conv('Waiting Customer', assignee: leaving)

    patch '/api/omni/v1/agent-state', params: { state: 'offline' }, headers: leaving_h, as: :json
    expect(response).to have_http_status(:conflict)
    expect(response.parsed_body).to include('error' => 'open_conversations', 'open_conversations_count' => 1)
    expect(response.parsed_body['conversations'].first).to include('id' => conversation.id, 'contact_name' => 'Waiting Customer')
    expect(conversation.reload.assignee_id).to eq(leaving.id)

    patch '/api/omni/v1/agent-state', params: { state: 'offline', confirm_release: true }, headers: leaving_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'state')).to eq('offline')
    expect(conversation.reload.assignee_id).not_to eq(leaving.id)
    released = Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'released')
    expect(released.count).to eq(1)
    expect(released.first.metadata).to include('user_id' => leaving.id, 'reason' => 'offline')
    expect(Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id).active.count).to eq(1)
  end

  it 'leaves the conversations of an unrouted inbox with the agent and asks for no confirmation' do
    admin, = provision_user(role: 'admin', email: 'rel2.adm@demo.local', name: 'Release Admin 2')
    agent, agent_h = provision_user(role: 'agent', email: 'rel2.one@demo.local', name: 'Unrouted Agent')
    expect(admin).to be_present
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: agent_h, as: :json
    conversation = create_conv('Unrouted Customer', assignee: agent)

    # No routing rule on this inbox: nobody would pick the conversation up,
    # so it is not released and the agent is not asked to confirm.
    patch '/api/omni/v1/agent-state', params: { state: 'offline' }, headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conversation.reload.assignee_id).to eq(agent.id)
    expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'released')).to be_empty
  end

  it 'releases through the disconnect sweep once, without handing the conversation to another stale agent' do
    admin, = provision_user(role: 'admin', email: 'rel4.adm@demo.local', name: 'Release Admin 4')
    one, one_h = provision_user(role: 'agent', email: 'rel4.one@demo.local', name: 'Stale One')
    two, two_h = provision_user(role: 'agent', email: 'rel4.two@demo.local', name: 'Stale Two')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(agent_disconnect_timeout_sec: 30)
    workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Sweep Desk', priority: 1, member_ids: [one.id, two.id] }, actor: admin
    )
    Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: workgroup, name: 'Sweep Rule')
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: one_h, as: :json
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: two_h, as: :json
    # Routed on create: it gets a queue entry and one of the two agents.
    conversation = create_conv('Swept Customer', assignee: nil)
    expect([one.id, two.id]).to include(conversation.reload.assignee_id)

    # Both agents lose their connection in the same minute.
    Omni::AgentState.where(account_id: workspace.id).update_all(last_heartbeat_at: 5.minutes.ago, since: 5.minutes.ago)
    expect(Omni::AgentStateService.new(account: workspace).sweep_disconnected!).to eq(2)

    expect(conversation.reload.assignee_id).to be_nil
    events = Omni::ConversationEvent.where(conversation_id: conversation.id)
    expect(events.where(event_type: 'released').count).to eq(1)
    expect(events.where(event_type: 'released').first.metadata).to include('reason' => 'disconnected')
    expect(events.where(event_type: 'assigned').count).to eq(1)
    entries = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id).active
    expect(entries.map { |entry| [entry.status, entry.assigned_user_id] }).to eq([['queued', nil]])
    # The first turn keeps its own times; the second turn waits from the release (ponytail review).
    first = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id, status: 'completed').sole
    expect(first.assigned_at).to be_present
    expect(entries.first.enqueued_at).to be >= first.completed_at
    expect(entries.first.id).not_to eq(first.id)
  end

  # Field feedback A9: a customer who came back from snooze was handed to
  # an agent of another brand.
  it 're-queues a conversation that wakes from snooze in its own workgroup, never in another one' do
    admin, = provision_user(role: 'admin', email: 'rel3.adm@demo.local', name: 'Release Admin 3')
    away, = provision_user(role: 'agent', email: 'rel3.away@demo.local', name: 'Away Agent')
    other, other_h = provision_user(role: 'agent', email: 'rel3.other@demo.local', name: 'Other Brand Agent')
    manager = Omni::WorkgroupManager.new(account: workspace)
    own_desk = manager.create!(attrs: { name: 'Brand One Desk', priority: 1, member_ids: [away.id] }, actor: admin)
    other_desk = manager.create!(attrs: { name: 'Brand Two Desk', priority: 1, member_ids: [other.id] }, actor: admin)
    other_channel = Channel::WebWidget.create!(account: workspace, website_url: 'https://brand-two.example.test')
    other_inbox = Inbox.create!(account: workspace, name: 'Brand Two Webchat', channel: other_channel)
    Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: own_desk, name: 'Brand One Rule')
    Omni::RoutingRule.create!(account: workspace, inbox: other_inbox, workgroup: other_desk, name: 'Brand Two Rule')
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: other_h, as: :json
    conversation = create_conv('Snoozed Customer', assignee: away)

    conversation.update!(status: :snoozed)
    conversation.update!(status: :open)

    expect(conversation.reload.assignee_id).to be_nil
    entries = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conversation.id).active
    expect(entries.map(&:workgroup_id)).to eq([own_desk.id])
    expect(entries.first.status).to eq('queued')
  end
end
