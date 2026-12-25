# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Unified Inbox Conversations, Ownership, Join/Transfer, Snooze & AI Desktop',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Inbox Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role:, email:, sub:, name: nil)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => name || "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  def provision_user(role:, email:, sub:)
    headers = auth_headers(role: role, email: email, sub: sub)
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Acme Webchat', tag: 'acme_p3_web' }
    )
  end

  let!(:label_vip) do
    Omni::ConversationLabel.create!(account: workspace, title: 'VIP Customer', color: '#1AB296', position: 1)
  end

  def create_conversation(contact_name:, email:, assignee: nil, status: :open, team: nil, snoozed_until: nil)
    contact = Contact.create!(account: workspace, name: contact_name, email: email)
    ci = ContactInbox.create!(contact: contact, inbox: web_channel.inbox, source_id: SecureRandom.hex(8))
    Conversation.create!(
      account: workspace, inbox: web_channel.inbox, contact: contact, contact_inbox: ci,
      assignee: assignee, status: status, team: team, snoozed_until: snoozed_until
    )
  end

  it 'counts scopes inside the Livechat history window like the list does (old-phases review 2)' do
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.count.sup@demo.local', sub: 'sub-p3-count-sup')
    InboxMember.create!(inbox: web_channel.inbox, user: sup)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(livechat_history_duration_min: 60)

    recent = create_conversation(contact_name: 'Recent Resolved', email: 'recent@example.test', status: :resolved)
    old = create_conversation(contact_name: 'Old Resolved', email: 'old@example.test', status: :resolved)
    old.update_columns(last_activity_at: 3.days.ago)
    old_open = create_conversation(contact_name: 'Old Open', email: 'oldopen@example.test')
    old_open.update_columns(last_activity_at: 3.days.ago)

    get '/api/omni/v1/inbox/conversations', params: { scope: 'all_resolved' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    body = response.parsed_body
    expect(body['conversations'].map { |c| c['id'] }).to eq([recent.id])
    expect(body.dig('meta', 'total')).to eq(1)
    expect(body.dig('meta', 'scope_counts', 'all_resolved')).to eq(1)
    # Open conversations are always inside the window, however old.
    expect(body.dig('meta', 'scope_counts', 'unassigned')).to eq(1)
    expect(body.dig('meta', 'scope_counts', 'all')).to eq(2)

    get '/api/omni/v1/inbox/conversations', params: { scope: 'all_resolved', include_older: true }, headers: sup_h
    body = response.parsed_body
    expect(body['conversations'].map { |c| c['id'] }).to contain_exactly(recent.id, old.id)
    expect(body.dig('meta', 'scope_counts', 'all_resolved')).to eq(2)
    expect(body.dig('meta', 'scope_counts', 'all')).to eq(3)
  end

  it 'exposes pubsub_token on /me, lists paginated conversations, enforces scope_counts, and logs EXPLAIN plan' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.agent1@demo.local', sub: 'sub-p3-a1')
    InboxMember.create!(inbox: web_channel.inbox, user: agent)

    get '/api/omni/v1/me', headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('user', 'pubsub_token')).to be_present

    c_mine = create_conversation(contact_name: 'Nadia Mansour', email: 'nadia@example.test', assignee: agent)
    c_mine.update_labels([label_vip.slug])
    c_mine.messages.create!(account: workspace, inbox: web_channel.inbox, sender: c_mine.contact,
                            message_type: :incoming, content: 'Need help with invoice')
    create_conversation(contact_name: 'Karim Adel', email: 'karim@example.test', assignee: nil)
    c_bot = create_conversation(contact_name: 'Bot Visitor', email: 'botv@example.test', status: :pending)

    get '/api/omni/v1/inbox/conversations', params: { scope: 'my_assigned', per_page: 200 }, headers: agent_h
    expect(response).to have_http_status(:ok)
    body = response.parsed_body
    expect(body.dig('meta', 'per_page')).to eq(50)
    expect(body['conversations'].map { |c| c['id'] }).to eq([c_mine.id])
    expect(body['conversations'].first['unread_count']).to eq(1)
    expect(body.dig('meta', 'scope_counts', 'my_assigned')).to eq(1)
    expect(body.dig('meta', 'scope_counts', 'unassigned')).to eq(1)
    expect(body.dig('meta', 'scope_counts', 'with_bot')).to eq(1)

    # AI Agent Desktop mode returns only bot-handled conversations (🟡 10)
    get '/api/omni/v1/inbox/conversations', params: { mode: 'ai_desktop' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['conversations'].map { |c| c['id'] }).to eq([c_bot.id])

    # Search, label, and highest_priority sort filters (pure Arel, 🟡 9)
    get '/api/omni/v1/inbox/conversations',
        params: { scope: 'all', label: label_vip.slug, q: 'Nadia', sort: 'highest_priority' }, headers: agent_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['conversations'].map { |c| c['id'] }).to eq([c_mine.id])

    # Print real Postgres EXPLAIN plan in spec only (not on production service, 🟡 9)
    plan = Omni::InboxQueryService.new(
      account: workspace, user: agent, role: 'agent', params: { scope: 'my_assigned', sort: 'latest_message' }
    ).list_relation.limit(25).explain.inspect
    expect(plan).to include('conversations')
    puts "\n[OMNI_EXPLAIN_PLAN_START]\n#{plan}\n[OMNI_EXPLAIN_PLAN_END]\n"
  end

  it 'says since when the customer waits, only where a person must answer' do
    sup, sup_h = provision_user(role: 'supervisor', email: 'p12.lamp.sup@demo.local', sub: 'sub-p12-lamp-sup')
    InboxMember.create!(inbox: web_channel.inbox, user: sup)
    since = 7.minutes.ago.change(usec: 0)
    waiting, answered, snoozed, with_bot = %w[Waiting Answered Snoozed Bot].map do |name|
      create_conversation(contact_name: name, email: "#{name.downcase}@example.test")
    end
    [waiting, snoozed, with_bot].each { |c| c.update_columns(waiting_since: since) }
    answered.update_columns(waiting_since: nil)
    snoozed.update_columns(status: Conversation.statuses[:snoozed])
    with_bot.update_columns(status: Conversation.statuses[:pending])

    get '/api/omni/v1/inbox/conversations', params: { scope: 'all' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    by_id = response.parsed_body['conversations'].index_by { |c| c['id'] }
    expect(Time.iso8601(by_id.fetch(waiting.id)['waiting_since'])).to eq(since)
    expect(by_id.fetch(answered.id)['waiting_since']).to be_nil
    expect(by_id.values_at(snoozed.id, with_bot.id).compact.pluck('waiting_since')).to all(be_nil)
  end

  it 'enforces strict server-side ownership (🔴 1) and Investigate read-only RBAC without trusting client headers' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.owner@demo.local', sub: 'sub-p3-owner')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.sup@demo.local', sub: 'sub-p3-sup')
    InboxMember.create!(inbox: web_channel.inbox, user: agent)
    InboxMember.create!(inbox: web_channel.inbox, user: sup)

    conv = create_conversation(contact_name: 'Heba Salem', email: 'heba@example.test', assignee: agent)

    # Agent denied Investigate mode (403)
    get '/api/omni/v1/inbox/conversations', params: { mode: 'investigate' }, headers: agent_h
    expect(response).to have_http_status(:forbidden)
    get "/api/omni/v1/inbox/conversations/#{conv.id}", params: { mode: 'investigate' }, headers: agent_h
    expect(response).to have_http_status(:forbidden)

    # Supervisor allowed Investigate mode, read_only=true, does NOT mutate agent_last_seen_at
    get "/api/omni/v1/inbox/conversations/#{conv.id}", params: { mode: 'investigate' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('conversation', 'read_only')).to be(true)
    expect(response.parsed_body.dig('conversation', 'investigate_mode')).to be(true)
    expect(conv.reload.agent_last_seen_at).to be_nil

    # Non-assignee without mode=investigate still receives read_only=true & requires_join=true (🟡 8)
    get "/api/omni/v1/inbox/conversations/#{conv.id}", headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('conversation', 'read_only')).to be(true)
    expect(response.parsed_body.dig('conversation', 'investigate_mode')).to be(false)
    expect(response.parsed_body.dig('conversation', 'requires_join')).to be(true)
    expect(response.parsed_body.dig('conversation', 'can_write')).to be(false)

    # Supervisor is NOT assignee -> ALL conversation mutations return 403 even with no investigate header
    post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
         params: { mode: 'message', content: 'Unauthorized reply' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/snooze",
         params: { snoozed_until: 2.hours.from_now.iso8601 }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/resolve", headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    put "/api/omni/v1/inbox/conversations/#{conv.id}/labels",
        params: { labels: [label_vip.slug] }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/mark-read", headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    patch "/api/omni/v1/inbox/conversations/#{conv.id}/contact",
          params: { name: 'Tampered Name' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/tickets',
         params: { conversation_id: conv.id, subject: 'Blocked ticket' }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)
  end

  it 'enforces join/transfer access boundaries (🟠 2) without creating InboxMember rows' do
    agent1, a1_h = provision_user(role: 'agent', email: 'p3.join1@demo.local', sub: 'sub-p3-j1')
    agent2, a2_h = provision_user(role: 'agent', email: 'p3.join2@demo.local', sub: 'sub-p3-j2')
    outsider, = provision_user(role: 'agent', email: 'p3.outsider@demo.local', sub: 'sub-p3-out')
    sup, sup_h = provision_user(role: 'supervisor', email: 'p3.joinsup@demo.local', sub: 'sub-p3-jsup')

    InboxMember.create!(inbox: web_channel.inbox, user: agent1)
    InboxMember.create!(inbox: web_channel.inbox, user: agent2)
    InboxMember.create!(inbox: web_channel.inbox, user: sup)
    # outsider intentionally NOT in web_channel.inbox

    conv = create_conversation(contact_name: 'Tarek Nabil', email: 'tarek@example.test', assignee: nil)
    initial_members = InboxMember.count

    # Agent1 joins unassigned conversation -> 200, no InboxMember created
    post "/api/omni/v1/inbox/conversations/#{conv.id}/join", headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.assignee_id).to eq(agent1.id)
    expect(InboxMember.count).to eq(initial_members)

    # Agent2 CANNOT take over agent1's assigned conversation -> 403
    post "/api/omni/v1/inbox/conversations/#{conv.id}/join", headers: a2_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Agent1 CANNOT transfer to outsider without inbox access -> 422, no InboxMember created
    post "/api/omni/v1/inbox/conversations/#{conv.id}/transfer",
         params: { target_type: 'agent', target_id: outsider.id }, headers: a1_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
    expect(InboxMember.count).to eq(initial_members)

    # Agent1 CAN transfer to agent2 who already has inbox access -> 200 with note
    post "/api/omni/v1/inbox/conversations/#{conv.id}/transfer",
         params: { target_type: 'agent', target_id: agent2.id, note: 'Handing over billing check' },
         headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.assignee_id).to eq(agent2.id)
    expect(InboxMember.count).to eq(initial_members)

    # Supervisor CAN take over agent2's assigned conversation -> 200
    post "/api/omni/v1/inbox/conversations/#{conv.id}/join", headers: sup_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.assignee_id).to eq(sup.id)
    expect(InboxMember.count).to eq(initial_members)

    # Transfer to workgroup clears assignee and routes via RoutingEngine
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Tier 2 Queue', priority: 2, member_ids: [agent1.id], inbox_ids: [web_channel.inbox_id] },
      actor: sup
    )
    post "/api/omni/v1/inbox/conversations/#{conv.id}/transfer",
         params: { target_type: 'workgroup', target_id: wg.id }, headers: sup_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.team_id).to eq(wg.chatwoot_team_id)
  end

  it 'lists for an agent exactly the people a transfer accepts, without e-mail addresses' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.tr1@demo.local', sub: 'sub-p3-tr1')
    peer, = provision_user(role: 'agent', email: 'p3.tr2@demo.local', sub: 'sub-p3-tr2')
    admin, = provision_user(role: 'admin', email: 'p3.tr3@demo.local', sub: 'sub-p3-tr3')
    helper, helper_h = provision_user(role: 'collaborator', email: 'p3.tr4@demo.local', sub: 'sub-p3-tr4')
    provision_user(role: 'agent', email: 'p3.tr5@demo.local', sub: 'sub-p3-tr5') # not in the channel
    [agent, peer, helper].each { |user| InboxMember.create!(inbox: web_channel.inbox, user: user) }
    conv = create_conversation(contact_name: 'Salma Adel', email: 'salma@example.test', assignee: agent)

    get "/api/omni/v1/inbox/conversations/#{conv.id}/transfer-agents", headers: agent_h
    expect(response).to have_http_status(:ok)
    listed = response.parsed_body['agents']
    expect(listed.pluck('user_id')).to contain_exactly(agent.id, peer.id, admin.id)
    expect(listed.flat_map(&:keys).uniq).to contain_exactly('user_id', 'name', 'initials', 'role')

    service = Omni::InboxTransferService.new(account: workspace, user: agent)
    expect(User.where(id: listed.pluck('user_id')).filter_map { |user| service.agent_refusal(conv, user) }).to be_empty

    get "/api/omni/v1/inbox/conversations/#{conv.id}/transfer-agents", headers: helper_h
    expect(response).to have_http_status(:forbidden)
  end

  it 'wakes snoozed conversations via Chatwoot ReopenSnoozedConversationsJob (🟠 3) and supports resolve+ticket' do
    agent1, a1_h = provision_user(role: 'agent', email: 'p3.sn1@demo.local', sub: 'sub-p3-sn1')
    agent2, = provision_user(role: 'agent', email: 'p3.sn2@demo.local', sub: 'sub-p3-sn2')
    InboxMember.create!(inbox: web_channel.inbox, user: agent1)
    InboxMember.create!(inbox: web_channel.inbox, user: agent2)

    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Snooze Desk', priority: 1, allow_agent_readiness: true,
               member_ids: [agent1.id, agent2.id], inbox_ids: [web_channel.inbox_id] },
      actor: agent1
    )
    Omni::AgentState.create!(account: workspace, user: agent1, state: 'offline', since: Time.current)
    Omni::AgentState.create!(account: workspace, user: agent2, state: 'ready', since: Time.current)

    conv = create_conversation(contact_name: 'Omar Fathy', email: 'omar@example.test',
                               assignee: agent1, team: Team.find(wg.chatwoot_team_id))

    # Past timestamp rejected (422)
    post "/api/omni/v1/inbox/conversations/#{conv.id}/snooze",
         params: { snoozed_until: 5.minutes.ago.iso8601 }, headers: a1_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Future snooze succeeds
    post "/api/omni/v1/inbox/conversations/#{conv.id}/snooze",
         params: { snoozed_until: 1.hour.from_now.iso8601 }, headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload).to be_snoozed

    # Simulate snooze elapsed and run Chatwoot's built-in job -> unsnoozed event + re-routed to ready agent2
    conv.update_column(:snoozed_until, 2.minutes.ago)
    Conversations::ReopenSnoozedConversationsJob.perform_now
    conv.reload
    expect(conv).to be_open
    expect(conv.assignee_id).to eq(agent2.id)
    expect(Omni::ConversationEvent.where(conversation_id: conv.id, event_type: 'unsnoozed')).to exist

    # Re-assign back to agent1 to verify mark-read, labels, resolve+ticket, reopen
    conv.update!(assignee_id: agent1.id)
    post "/api/omni/v1/inbox/conversations/#{conv.id}/mark-read", headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.agent_last_seen_at).to be_present

    put "/api/omni/v1/inbox/conversations/#{conv.id}/labels",
        params: { labels: [label_vip.slug] }, headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload.cached_label_list_array).to include(label_vip.slug)

    post "/api/omni/v1/inbox/conversations/#{conv.id}/resolve",
         params: { ticket: { subject: 'Follow up shipping credit', priority: 'high' } }, headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload).to be_resolved
    expect(response.parsed_body.dig('ticket', 'ticket_number')).to eq(1001)
    expect(response.parsed_body.dig('ticket', 'display_number')).to eq('TKT-1001')

    post "/api/omni/v1/inbox/conversations/#{conv.id}/reopen", headers: a1_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(conv.reload).to be_open
  end

  it 'drains the next queued conversation to the freed agent on resolve and transfer-to-workgroup (🔴 1)' do
    agent, agent_h = provision_user(role: 'agent', email: 'p3.drain.a@demo.local', sub: 'sub-p3-drain-a')
    other_agent, = provision_user(role: 'agent', email: 'p3.drain.b@demo.local', sub: 'sub-p3-drain-b')
    InboxMember.create!(inbox: web_channel.inbox, user: agent)
    InboxMember.create!(inbox: web_channel.inbox, user: other_agent)

    wg_primary = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: {
        name: 'Primary Cap 1', priority: 1, max_concurrent_conversations: 1,
        member_ids: [agent.id], inbox_ids: [web_channel.inbox_id]
      },
      actor: agent
    )
    wg_escalation = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Escalation Desk', priority: 2, member_ids: [other_agent.id] },
      actor: agent
    )
    Omni::AgentState.create!(account: workspace, user: agent, state: 'ready', since: Time.current)
    Omni::AgentState.create!(account: workspace, user: other_agent, state: 'ready', since: Time.current)

    # First routed conversation fills agent's capacity (1/1); second waits in queue
    c1 = create_conversation(contact_name: 'Queued One', email: 'q1@example.test', assignee: nil)
    c2 = create_conversation(contact_name: 'Queued Two', email: 'q2@example.test', assignee: nil)
    expect(c1.reload.assignee_id).to eq(agent.id)
    expect(c2.reload.assignee_id).to be_nil

    # Resolving c1 via Unified Inbox frees capacity and hands c2 to agent (🔴 1);
    # the drain runs in Omni::QueueDrainJob after the request (old-phases review 5).
    post "/api/omni/v1/inbox/conversations/#{c1.id}/resolve", headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(c1.reload).to be_resolved
    expect(c2.reload.assignee_id).to be_nil
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(c2.reload.assignee_id).to eq(agent.id)

    # Enqueue c3 while agent is back at capacity (1/1), then transfer c2 to escalation workgroup -> c3 drains to agent
    c3 = create_conversation(contact_name: 'Queued Three', email: 'q3@example.test', assignee: nil)
    expect(c3.reload.assignee_id).to be_nil
    expect(wg_primary).to be_present

    post "/api/omni/v1/inbox/conversations/#{c2.id}/transfer",
         params: { target_type: 'workgroup', target_id: wg_escalation.id }, headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(c2.reload.team_id).to eq(wg_escalation.chatwoot_team_id)
    expect(c3.reload.assignee_id).to eq(agent.id)
  end
end
