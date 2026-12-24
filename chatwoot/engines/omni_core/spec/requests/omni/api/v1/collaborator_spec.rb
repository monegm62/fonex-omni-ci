# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 P11.2: verifies the Collaborator role matrix, Keycloak ceiling
# interaction, and every "never" constraint across controllers, routing,
# Monitor readiness counts, exports, search, ActionCable, and Agent Assist.
RSpec.describe 'Omni API v1 — P11.2 Collaborator role & permissions matrix', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Collaborator Demo') }
  let(:ai_secret) { 'collab-ai-secret-0123456789abcdef012' }

  around do |example|
    prev = ENV.to_h.slice('OMNI_DEFAULT_WORKSPACE_ID', 'OMNI_SERVICE_TOKEN_SECRET')
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = ai_secret
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev['OMNI_DEFAULT_WORKSPACE_ID']
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = prev['OMNI_SERVICE_TOKEN_SECRET']
  end

  def token_for(role, sub:, email:, name: 'Collab Demo')
    OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
  end

  def headers_for(token)
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
  end

  def provision!(role, sub:, email:, name: 'Collab Demo')
    hdrs = headers_for(token_for(role, sub: sub, email: email, name: name))
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  def service_headers(account_id)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: 'omni-ai', audience: 'omni-core',
                                                            account_id: account_id, secret: ai_secret)}" }
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-col-adm', email: 'col.adm@demo.local', name: 'Col Admin') }
  let!(:agent_pair) { provision!('agent', sub: 'sub-col-ag', email: 'col.ag@demo.local', name: 'Col Agent') }
  let!(:collab_pair) { provision!('collaborator', sub: 'sub-col-c', email: 'col.c@demo.local', name: 'Col Member') }
  let(:admin_user) { admin_pair[0] }
  let(:admin_h) { admin_pair[1] }
  let(:agent_user) { agent_pair[0] }
  let(:collab_user) { collab_pair[0] }
  let(:collab_h) { collab_pair[1] }

  let!(:channel_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Collab Webchat', tag: 'collab_webchat' }
    )
  end
  let!(:wg_in) do
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Assigned WG', priority: 1, inbox_ids: [channel_cfg.inbox_id], member_ids: [agent_user.id, collab_user.id] }
    )
  end
  let!(:wg_out) do
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Other WG', priority: 2, inbox_ids: [channel_cfg.inbox_id], member_ids: [agent_user.id] }
    )
  end
  let!(:contact_in) { Contact.create!(account: workspace, name: 'Inside Customer', email: 'in@demo.local') }
  let!(:contact_out) { Contact.create!(account: workspace, name: 'Outside Customer', email: 'out@demo.local') }
  let!(:conv_in) do
    ci = ContactInbox.create!(contact: contact_in, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact_in, contact_inbox: ci,
                         team_id: wg_in.chatwoot_team_id, assignee: agent_user)
  end
  let!(:conv_out) do
    ci = ContactInbox.create!(contact: contact_out, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact_out, contact_inbox: ci,
                         team_id: wg_out.chatwoot_team_id, assignee: agent_user)
  end

  it 'keeps Keycloak ceiling working for Collaborator and unknown roles' do
    expect(Omni::Rbac.effective_role('collaborator', 'admin')).to eq('collaborator')
    expect(Omni::Rbac.effective_role('admin', 'collaborator')).to eq('collaborator')
    expect(Omni::Rbac.effective_role('agent', 'collaborator')).to eq('collaborator')
    expect(Omni::Rbac.effective_role('collaborator', 'unknown_role')).to eq('unknown_role')
    expect(Omni::Rbac.at_least?('unknown_role', 'collaborator')).to be(false)
    expect(Omni::Rbac.at_least?('collaborator', 'agent')).to be(false)
    expect(Omni::Rbac.can?('unknown_role', :inbox_read_scope)).to be(false)
  end

  it 'allows reading conversations and adding Notes inside assigned workgroups only' do
    get '/api/omni/v1/inbox/conversations', headers: collab_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['conversations'].map { |c| c['id'] }).to eq([conv_in.id])

    get '/api/omni/v1/inbox/conversations', params: { q: 'Outside' }, headers: collab_h
    expect(response.parsed_body['conversations']).to be_empty

    get "/api/omni/v1/inbox/conversations/#{conv_in.id}", headers: collab_h
    expect(response).to have_http_status(:ok)

    get "/api/omni/v1/inbox/conversations/#{conv_out.id}", headers: collab_h
    expect(response).to have_http_status(:not_found)

    get "/api/omni/v1/inbox/conversations/#{conv_out.id}/attachments", headers: collab_h
    expect(response).to have_http_status(:not_found)

    post "/api/omni/v1/inbox/conversations/#{conv_in.id}/messages",
         params: { mode: 'note', content: 'Internal collaborator note' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:created)

    post "/api/omni/v1/inbox/conversations/#{conv_out.id}/messages",
         params: { mode: 'note', content: 'Should fail' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:not_found)
  end

  it 'forbids replying, whispers, templates, outbound, social reply, and conversation mutations' do
    %w[message whisper].each do |mode|
      post "/api/omni/v1/inbox/conversations/#{conv_in.id}/messages",
           params: { mode: mode, content: 'Nope' }, headers: collab_h, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    post "/api/omni/v1/inbox/conversations/#{conv_in.id}/templates",
         params: { template_name: 'hello', language: 'en' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/inbox/outbound/email',
         params: { channel_id: channel_cfg.id, to_email: 'x@demo.local', body: 'hi' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/inbox/outbound/whatsapp-template',
         params: { channel_id: channel_cfg.id, phone_number: '+201234567890', template_name: 'hi' },
         headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    %w[join transfer snooze unsnooze resolve reopen mark-read].each do |action|
      post "/api/omni/v1/inbox/conversations/#{conv_in.id}/#{action}", headers: collab_h, as: :json
      expect(response).to have_http_status(:forbidden), "Expected 403 for #{action}, got #{response.status}"
    end

    put "/api/omni/v1/inbox/conversations/#{conv_in.id}/labels", params: { labels: [] }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    patch "/api/omni/v1/inbox/conversations/#{conv_in.id}/contact", params: { name: 'Hack' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)
  end

  it 'forbids exports, assigning conversations, Ready state, Monitor, Setup, AI, Campaigns, and Agent Assist' do
    expect(Omni::WorkgroupMember.find_by!(workgroup: wg_in, user: collab_user).routable).to be(false)

    # Cannot be transferred/assigned a conversation.
    expect do
      Omni::InboxTransferService.new(account: workspace, user: admin_user)
                                .transfer!(conv_in, target_type: 'agent', target_id: collab_user.id)
    end.to raise_error(Omni::InboxActionService::ValidationError, /Collaborators cannot be assigned/)

    # Cannot switch to Ready.
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Even if state + routable are forced in DB, routing and Ready counts exclude Collaborator.
    Omni::AgentState.find_or_create_by!(account: workspace, user: collab_user) do |s|
      s.state = 'ready'
      s.since = Time.current
    end.update_columns(state: 'ready')
    Omni::WorkgroupMember.where(workgroup: wg_in, user: collab_user).update_all(routable: true)

    get '/api/omni/v1/monitor/workgroups', headers: admin_h
    wg_row = response.parsed_body['workgroups'].find { |w| w['id'] == wg_in.id }
    expect(wg_row['ready_members']).to eq(0)

    unassigned = Conversation.create!(
      account: workspace, inbox: channel_cfg.inbox, contact: contact_in,
      contact_inbox: ContactInbox.create!(contact: contact_in, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    )
    entry = Omni::RoutingEngine.new(account: workspace).route_conversation!(unassigned, workgroup: wg_in)
    expect(entry.assigned_user_id).to be_nil

    # Exports forbidden.
    get "/api/omni/v1/inbox/conversations/#{conv_in.id}/export", headers: collab_h
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/tickets/export', headers: collab_h
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/contacts/export', headers: collab_h
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/faqs/export', headers: collab_h
    expect(response).to have_http_status(:forbidden)

    # Supervisor/Admin/Setup/Campaigns/Reports/Channels/Workgroups forbidden.
    %w[
      /api/omni/v1/monitor/overview /api/omni/v1/workgroups /api/omni/v1/queue-entries
      /api/omni/v1/reports/home-summary /api/omni/v1/reports/catalog /api/omni/v1/channels
      /api/omni/v1/language-settings /api/omni/v1/livechat-settings /api/omni/v1/custom-field-templates
      /api/omni/v1/canned-responses /api/omni/v1/campaigns /api/omni/v1/members /api/omni/v1/audit-logs
    ].each do |path|
      get path, headers: collab_h
      expect(response).to have_http_status(:forbidden), "Expected 403 for GET #{path}, got #{response.status}"
    end

    # MonitorChannel rejects Collaborator.
    tok = token_for('collaborator', sub: 'sub-col-c', email: 'col.c@demo.local')
    fake_conn = double('ActionCableConnection', identifiers: [], logger: Rails.logger, server: ActionCable.server, transmissions: [])
    ch = Omni::MonitorChannel.new(fake_conn, 'mon', { token: tok, account_id: workspace.id })
    allow(ch).to receive(:stream_from)
    ch.subscribed
    expect(ch.send(:subscription_rejected?)).to be(true)

    # Internal Agent Assist rejects Collaborator.
    get "/api/omni/internal/v1/assist/conversations/#{conv_in.id}",
        params: { user_id: collab_user.id }, headers: service_headers(workspace.id)
    expect(response).to have_http_status(:not_found)
  end

  it 'allows scoped tickets and contacts viewing while forbidding assignment, deletion, and contact writes' do
    ticket_in = Omni::Ticket.create!(account: workspace, subject: 'Inside Ticket', workgroup: wg_in,
                                     inbox: channel_cfg.inbox, contact: contact_in, created_by_user: agent_user)
    ticket_out = Omni::Ticket.create!(account: workspace, subject: 'Outside Ticket', workgroup: wg_out,
                                      inbox: channel_cfg.inbox, contact: contact_out, created_by_user: agent_user)

    get '/api/omni/v1/tickets', headers: collab_h
    expect(response.parsed_body['tickets'].map { |t| t['id'] }).to eq([ticket_in.id])

    get "/api/omni/v1/tickets/#{ticket_out.id}", headers: collab_h
    expect(response).to have_http_status(:not_found)

    patch "/api/omni/v1/tickets/#{ticket_in.id}", params: { status: 'pending' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:ok)

    patch "/api/omni/v1/tickets/#{ticket_in.id}", params: { assignee_id: agent_user.id }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    delete "/api/omni/v1/tickets/#{ticket_in.id}", headers: collab_h
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/tickets',
         params: { subject: 'From scoped conv', conversation_id: conv_in.id }, headers: collab_h, as: :json
    expect(response).to have_http_status(:created)

    post '/api/omni/v1/tickets',
         params: { subject: 'With assignee', conversation_id: conv_in.id, assignee_id: agent_user.id },
         headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    get '/api/omni/v1/contacts', headers: collab_h
    expect(response.parsed_body['contacts'].map { |c| c['id'] }).to eq([contact_in.id])

    get "/api/omni/v1/contacts/#{contact_out.id}", headers: collab_h
    expect(response).to have_http_status(:not_found)

    post '/api/omni/v1/contacts', params: { name: 'Nope' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)

    patch "/api/omni/v1/contacts/#{contact_in.id}", params: { name: 'Nope' }, headers: collab_h, as: :json
    expect(response).to have_http_status(:forbidden)
  end

  it 'releases open routed conversations and marks non-routable when demoting an agent to collaborator' do
    Omni::AgentStateService.new(account: workspace).transition!(user: agent_user, state: 'ready')
    routed = Conversation.create!(
      account: workspace, inbox: channel_cfg.inbox, contact: contact_in,
      contact_inbox: ContactInbox.create!(contact: contact_in, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    )
    expect(routed.reload.assignee_id).to eq(agent_user.id)

    patch "/api/omni/v1/members/#{agent_user.id}", params: { role: 'collaborator' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)

    expect(routed.reload.assignee_id).to be_nil
    expect(Omni::AgentState.find_by!(account: workspace, user: agent_user).state).to eq('offline')
    expect(Omni::WorkgroupMember.where(user: agent_user).pluck(:routable)).to all(be(false))

    patch "/api/omni/v1/members/#{agent_user.id}", params: { role: 'agent' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(Omni::WorkgroupMember.where(user: agent_user).pluck(:routable)).to all(be(true))
  end
end
