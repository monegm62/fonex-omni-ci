# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 B2: Workspace capacity switch (Off by default), per-employee chat/email
# capacity, routing parity when Off, min(workgroup_cap, employee_cap) when On,
# concurrency safety under routing lock, lowering limit keeps existing chats, and
# live server-computed Full Capacity chip in Monitor.
RSpec.describe 'Omni API v1 — Phase 11 B2 Capacity', type: :request do
  let!(:workspace) { Account.create!(name: 'Capacity Demo WS') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision!(role, sub:, email:, name:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-cap-adm', email: 'cap.adm@demo.local', name: 'Cap Admin') }
  let!(:sup_pair) { provision!('supervisor', sub: 'sub-cap-sup', email: 'cap.sup@demo.local', name: 'Cap Sup') }
  let!(:ag1_pair) { provision!('agent', sub: 'sub-cap-ag1', email: 'cap.ag1@demo.local', name: 'Agent One') }
  let!(:ag2_pair) { provision!('agent', sub: 'sub-cap-ag2', email: 'cap.ag2@demo.local', name: 'Agent Two') }
  let(:admin_h) { admin_pair[1] }
  let(:sup_h) { sup_pair[1] }
  let(:ag1) { ag1_pair[0] }
  let(:ag2) { ag2_pair[0] }

  def make_chat_conv(inbox, idx)
    contact = Contact.create!(account: workspace, name: "Cust #{idx}")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: "src-chat-#{idx}-#{SecureRandom.hex(4)}")
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  describe 'Capacity settings & member capacity endpoints' do
    it 'defaults switch Off (5), allows Admin updates with audit, rejects non-Admin and invalid numbers' do
      get '/api/omni/v1/capacity-settings', headers: sup_h
      expect(response).to have_http_status(:forbidden)

      get '/api/omni/v1/capacity-settings', headers: admin_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['capacity_settings']).to eq(
        'check_on_agents_capacity' => false,
        'agents_capacity' => 5
      )

      put '/api/omni/v1/capacity-settings',
          params: { check_on_agents_capacity: true, agents_capacity: 3 },
          headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['capacity_settings']).to eq(
        'check_on_agents_capacity' => true,
        'agents_capacity' => 3
      )
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.capacity_settings_updated').count).to eq(1)

      put '/api/omni/v1/capacity-settings',
          params: { check_on_agents_capacity: true, agents_capacity: -1 },
          headers: admin_h, as: :json
      expect(response).to have_http_status(:unprocessable_entity)

      # Member per-medium capacity: partial update keeps omitted medium; explicit null clears it (F6)
      patch "/api/omni/v1/members/#{ag1.id}",
            params: { capacity: { chat: 2, email: 4 } },
            headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['member']['capacity']).to eq('chat' => 2, 'email' => 4)

      patch "/api/omni/v1/members/#{ag1.id}",
            params: { capacity: { chat: 3 } },
            headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['member']['capacity']).to eq('chat' => 3, 'email' => 4)

      patch "/api/omni/v1/members/#{ag1.id}",
            params: { capacity: { email: nil } },
            headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['member']['capacity']).to eq('chat' => 3, 'email' => nil)
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'member.capacity_updated').count).to eq(3)
    end
  end

  describe 'Routing parity, enforcement, concurrency, lowering limit, and Monitor Full Capacity' do
    let!(:web_cfg) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Cap Webchat', tag: 'cap_webchat' }
      )
    end
    let!(:email_channel) { Channel::Email.create!(account: workspace, email: 'support@cap-demo.local') }
    let!(:email_inbox) { Inbox.create!(account: workspace, name: 'Cap Email', channel: email_channel) }
    let!(:wg) do
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: {
          name: 'Cap Desk',
          priority: 1,
          routing_strategy: 'least_busy',
          max_concurrent_conversations: 4,
          inbox_ids: [web_cfg.inbox_id, email_inbox.id],
          member_ids: [ag1.id, ag2.id]
        }
      )
    end

    before do
      [ag1, ag2].each do |u|
        Omni::AgentState.create!(account: workspace, user: u, state: 'ready', since: 5.minutes.ago)
      end
    end

    it 'parity: with switch Off, routing picks the exact same agent as with no settings row' do
      # Set ag1 capacity to 0 — must be completely ignored while switch is Off!
      Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user_id: ag1.id).update!(capacity: { 'chat' => 0 })
      engine = Omni::RoutingEngine.new(account: workspace)

      # No settings row at all
      Omni::WorkspaceSetting.where(account_id: workspace.id).delete_all
      c1 = make_chat_conv(web_cfg.inbox, 1)
      entry_no_row = engine.route_conversation!(c1, workgroup: wg)

      # Reset and create settings row with switch Off
      c1.update!(status: :resolved)
      Omni::QueueEntry.delete_all
      Omni::WorkgroupMember.update_all(last_assigned_at: nil)
      Omni::WorkspaceSetting.create!(account: workspace, check_on_agents_capacity: false, agents_capacity: 1)

      c2 = make_chat_conv(web_cfg.inbox, 2)
      entry_off = engine.route_conversation!(c2, workgroup: wg)

      expect(entry_off.assigned_user_id).to eq(entry_no_row.assigned_user_id)
      expect(entry_off.assigned_user_id).to eq(ag1.id)
    end

    it 'enforces min(workgroup_cap, employee_cap) per medium, keeps existing chats when lowered, and reports live full_capacity' do
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace)
                            .update!(check_on_agents_capacity: true, agents_capacity: 5)
      # ag1: chat=1, email=2; ag2: chat=0 (cannot take chats), email=1
      Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user_id: ag1.id)
                               .update!(capacity: { 'chat' => 1, 'email' => 2 })
      Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user_id: ag2.id)
                               .update!(capacity: { 'chat' => 0, 'email' => 1 })

      engine = Omni::RoutingEngine.new(account: workspace)
      chat1 = make_chat_conv(web_cfg.inbox, 10)
      chat2 = make_chat_conv(web_cfg.inbox, 11)
      e1 = engine.route_conversation!(chat1, workgroup: wg)
      e2 = engine.route_conversation!(chat2, workgroup: wg)

      expect(e1.assigned_user_id).to eq(ag1.id)
      expect(e2.status).to eq('queued')
      expect(e2.assigned_user_id).to be_nil

      # Email has its own limit (ag1 has 0 emails < 2, ag2 has 0 emails < 1)
      mail1 = make_chat_conv(email_inbox, 12)
      em1 = engine.route_conversation!(mail1, workgroup: wg)
      expect(em1.assigned_user_id).to be_present

      # Monitor reports full_capacity: true for ag1 (1/1 chat)
      get '/api/omni/v1/monitor/members', headers: sup_h
      expect(response).to have_http_status(:ok)
      rows = response.parsed_body['members']
      ag1_row = rows.find { |r| r['user_id'] == ag1.id }
      expect(ag1_row['full_capacity']).to be(true)
      expect(ag1_row['active_by_medium']['chat']).to eq(1)

      # Lowering ag1's chat limit to 0 does NOT unassign chat1
      patch "/api/omni/v1/members/#{ag1.id}",
            params: { capacity: { chat: 0, email: 2 } },
            headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(chat1.reload.assignee_id).to eq(ag1.id)
      expect(chat1.open?).to be(true)
    end

    it 'does not exceed capacity when two conversations try to claim the same last slot' do
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace)
                            .update!(check_on_agents_capacity: true, agents_capacity: 1)
      Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user_id: ag2.id)
                               .update!(capacity: { 'chat' => 0 })

      engine = Omni::RoutingEngine.new(account: workspace)
      c1 = make_chat_conv(web_cfg.inbox, 21)
      c2 = make_chat_conv(web_cfg.inbox, 22)
      r1 = engine.route_conversation!(c1, workgroup: wg)
      r2 = engine.route_conversation!(c2, workgroup: wg)

      assigned = [r1, r2].select { |r| r.assigned_user_id == ag1.id }
      expect(assigned.size).to eq(1)
      expect(Conversation.where(account_id: workspace.id, status: :open, assignee_id: ag1.id).count).to eq(1)
    end
  end
end

# F9: Real two-thread, two-DB-connection concurrency race proving the routing lock
# prevents two simultaneous arrivals from exceeding an agent's capacity limit.
RSpec.describe 'Omni::RoutingEngine — F9 capacity concurrency race (non-transactional)', type: :request do
  self.use_transactional_tests = false

  let!(:race_ws) { Account.create!(name: "Cap Race #{SecureRandom.hex(4)}") }
  let!(:race_agent) do
    u = User.create!(name: 'Race Agent', email: "race.cap.#{SecureRandom.hex(4)}@demo.local", password: 'Password1!')
    AccountUser.create!(account: race_ws, user: u, role: :agent)
    Omni::WorkspaceMembership.create!(account: race_ws, user: u, role: 'agent', capacity: { 'chat' => 1 })
    u
  end
  let!(:web_cfg) do
    Omni::ChannelProvisioner.new(account: race_ws).create!(
      kind: 'webchat', attrs: { name: 'Race Webchat', tag: "race_wc_#{SecureRandom.hex(3)}" }
    )
  end
  let!(:wg) do
    Omni::WorkgroupManager.new(account: race_ws).create!(
      attrs: {
        name: 'Race Desk', priority: 1, routing_strategy: 'least_busy',
        max_concurrent_conversations: 5, inbox_ids: [web_cfg.inbox_id], member_ids: [race_agent.id]
      }
    )
  end

  before do
    Omni::WorkspaceSetting.create!(account: race_ws, check_on_agents_capacity: true, agents_capacity: 5)
    Omni::AgentState.create!(account: race_ws, user: race_agent, state: 'ready', since: 5.minutes.ago)
  end

  after do
    ActiveRecord::Base.connection_pool.with_connection do
      Omni::QueueEntry.where(account_id: race_ws.id).delete_all
      Omni::ConversationEvent.where(account_id: race_ws.id).delete_all
      Omni::RoutingRule.where(account_id: race_ws.id).delete_all
      Omni::WorkgroupMember.where(workgroup_id: wg.id).delete_all
      Omni::Workgroup.where(account_id: race_ws.id).delete_all
      Omni::ChannelConfig.where(account_id: race_ws.id).delete_all
      Omni::AgentState.where(account_id: race_ws.id).delete_all
      Omni::WorkspaceMembership.where(account_id: race_ws.id).delete_all
      Omni::WorkspaceSetting.where(account_id: race_ws.id).delete_all
      InboxMember.where(inbox_id: web_cfg.inbox_id).delete_all
      Conversation.where(account_id: race_ws.id).delete_all
      ContactInbox.where(inbox_id: web_cfg.inbox_id).delete_all
      Contact.where(account_id: race_ws.id).delete_all
      Inbox.where(account_id: race_ws.id).delete_all
      Channel::WebWidget.where(account_id: race_ws.id).delete_all
      AccountUser.where(account_id: race_ws.id).delete_all
      NotificationSetting.where(account_id: race_ws.id).delete_all
      race_ws.destroy!
      race_agent.destroy!
    end
  end

  it 'serializes two concurrent arrivals on two DB connections and never exceeds capacity 1' do
    convs = Array.new(2) do |i|
      contact = Contact.create!(account: race_ws, name: "Race Cust #{i}")
      ci = ContactInbox.create!(contact: contact, inbox: web_cfg.inbox, source_id: "race-src-#{i}-#{SecureRandom.hex(4)}")
      Conversation.create!(account: race_ws, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)
    end

    barrier = Concurrent::CyclicBarrier.new(2)
    entries = Concurrent::Array.new
    errors = Concurrent::Array.new

    threads = convs.map do |conv|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          acct = Account.find(race_ws.id)
          group = Omni::Workgroup.find(wg.id)
          c = Conversation.find(conv.id)
          barrier.wait
          entries << Omni::RoutingEngine.new(account: acct).route_conversation!(c, workgroup: group)
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)

    expect(errors).to be_empty
    expect(entries.count { |e| e.assigned_user_id == race_agent.id }).to eq(1)
    expect(entries.count { |e| e.status == 'queued' }).to eq(1)
    expect(Conversation.where(account_id: race_ws.id, status: :open, assignee_id: race_agent.id).count).to eq(1)
  end
end
