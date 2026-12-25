# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Workgroups & Routing Rules', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Workgroup Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'supervisor', email: 'wg.sup@demo.local', sub: 'sub-wg-sup')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  let!(:channel_config) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat',
      attrs: { name: 'Acme Web', tag: 'acme_wg_web' }
    )
  end

  it 'creates, lists, filters, sorts, updates, and deletes workgroups synced to Chatwoot Teams with RBAC' do
    sup_headers = auth_headers(role: 'supervisor', email: 'wg.sup1@demo.local', sub: 'sub-wg-sup1')
    agent_headers = auth_headers(role: 'agent', email: 'wg.agent1@demo.local', sub: 'sub-wg-agent1')

    # Provision agent user in workspace first via /me
    get '/api/omni/v1/me', headers: agent_headers
    agent_user = User.find_by!(email: 'wg.agent1@demo.local')

    # Agent cannot create workgroups (403)
    post '/api/omni/v1/workgroups',
         params: { name: 'Blocked Group', priority: 1 },
         headers: agent_headers,
         as: :json
    expect(response).to have_http_status(:forbidden)

    # Supervisor lists workspace members for Wizard Step 2
    get '/api/omni/v1/workspace-members', headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['members'].map { |m| m['user_id'] }).to include(agent_user.id)

    # Supervisor creates workgroup with priority, members, skills, and linked channel inbox
    post '/api/omni/v1/workgroups',
         params: {
           name: 'Acme VIP Support',
           description: 'Priority queue for VIP orders',
           priority: 1,
           allow_agent_readiness: true,
           routing_strategy: 'skill',
           max_concurrent_conversations: 3,
           handover_timeout_sec: 45,
           inbox_ids: [channel_config.inbox_id],
           members: [{ user_id: agent_user.id, skills: %w[vip billing], max_concurrent_conversations: 2 }]
         },
         headers: sup_headers,
         as: :json

    expect(response).to have_http_status(:created)
    wg = response.parsed_body['workgroup']
    expect(wg['name']).to eq('Acme VIP Support')
    expect(wg['priority']).to eq(1)
    expect(wg['allow_agent_readiness']).to be(true)
    expect(wg['chatwoot_team_id']).to be_present
    expect(wg['members_count']).to eq(1)
    expect(wg['members'].first['skills']).to eq(%w[vip billing])
    expect(wg['inbox_ids']).to eq([channel_config.inbox_id])
    expect(Team.find(wg['chatwoot_team_id']).members.ids).to include(agent_user.id)
    expect(Omni::AuditLog.where(action: 'workgroup.created')).to exist

    # Create a second group with priority 5 for search/filter/sort
    post '/api/omni/v1/workgroups',
         params: { name: 'Acme General Desk', priority: 5 },
         headers: sup_headers,
         as: :json
    expect(response).to have_http_status(:created)

    get '/api/omni/v1/workgroups', params: { priority: 1, q: 'VIP' }, headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['workgroups'].map { |g| g['name'] }).to eq(['Acme VIP Support'])

    get '/api/omni/v1/workgroups', params: { sort: 'members', dir: 'desc' }, headers: sup_headers
    expect(response.parsed_body['workgroups'].first['name']).to eq('Acme VIP Support')

    # Filter by assigned workgroup hides unassigned groups from non-admin users
    Omni::WorkspaceSetting.create!(account: workspace, filter_by_assigned_workgroup: true)
    get '/api/omni/v1/workgroups', headers: agent_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['filtered_by_assigned']).to be(true)
    expect(response.parsed_body['workgroups'].map { |g| g['name'] }).to eq(['Acme VIP Support'])

    # Admin still sees all groups and can inspect workgroup details
    admin_headers = auth_headers(role: 'admin', email: 'wg.admin@demo.local', sub: 'sub-wg-admin')
    get '/api/omni/v1/workgroups', headers: admin_headers
    expect(response.parsed_body['filtered_by_assigned']).to be(false)
    expect(response.parsed_body['total']).to eq(2)

    get "/api/omni/v1/workgroups/#{wg['id']}", headers: admin_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('workgroup', 'name')).to eq('Acme VIP Support')

    # Update & delete workgroup
    patch "/api/omni/v1/workgroups/#{wg['id']}",
          params: { name: 'Acme VIP Support Updated', priority: 2 },
          headers: admin_headers,
          as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('workgroup', 'priority')).to eq(2)

    delete "/api/omni/v1/workgroups/#{wg['id']}", headers: admin_headers
    expect(response).to have_http_status(:ok)
    expect(Omni::Workgroup.where(id: wg['id'])).not_to exist
  end

  it 'refuses to delete a workgroup while conversations wait in its queue (old-phases review 6)' do
    sup_headers = auth_headers(role: 'supervisor', email: 'wg.del.sup@demo.local', sub: 'sub-wg-del-sup')
    get '/api/omni/v1/me', headers: sup_headers
    workgroup = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Waiting Desk', priority: 1, inbox_ids: [channel_config.inbox_id] }
    )
    contact = Contact.create!(account: workspace, name: 'Waiting Customer')
    ci = ContactInbox.create!(contact: contact, inbox: channel_config.inbox, source_id: SecureRandom.uuid)
    conversation = Conversation.create!(account: workspace, inbox: channel_config.inbox, contact: contact,
                                        contact_inbox: ci)
    entry = Omni::QueueEntry.find_by!(conversation_id: conversation.id)
    expect(entry.status).to eq('queued')

    delete "/api/omni/v1/workgroups/#{workgroup.id}", headers: sup_headers
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body['error']).to eq('workgroup_has_queued_conversations')
    expect(response.parsed_body['queued_count']).to eq(1)
    expect(Omni::Workgroup.where(id: workgroup.id)).to exist
    expect(entry.reload.status).to eq('queued')
    expect(Omni::AuditLog.where(action: 'workgroup.deleted', target_id: workgroup.id)).not_to exist

    # Once nobody waits (the conversation is resolved) the delete goes through.
    conversation.resolved!
    delete "/api/omni/v1/workgroups/#{workgroup.id}", headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(Omni::Workgroup.where(id: workgroup.id)).not_to exist
  end

  it 'manages routing rules CRUD and enforces supervisor RBAC' do
    sup_headers = auth_headers(role: 'supervisor', email: 'rr.sup@demo.local', sub: 'sub-rr-sup')
    agent_headers = auth_headers(role: 'agent', email: 'rr.agent@demo.local', sub: 'sub-rr-agent')

    post '/api/omni/v1/workgroups', params: { name: 'Routing Target', priority: 2 }, headers: sup_headers, as: :json
    wg_id = response.parsed_body.dig('workgroup', 'id')

    post '/api/omni/v1/routing-rules',
         params: { inbox_id: channel_config.inbox_id, workgroup_id: wg_id, name: 'Arabic VIP Rule',
                   conditions: { locale: 'ar', required_skills: ['arabic'] }, priority_override: 1 },
         headers: agent_headers,
         as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/routing-rules',
         params: { inbox_id: channel_config.inbox_id, workgroup_id: wg_id, name: 'Arabic VIP Rule',
                   conditions: { locale: 'ar', required_skills: ['arabic'] }, priority_override: 1 },
         headers: sup_headers,
         as: :json
    expect(response).to have_http_status(:created)
    rule_id = response.parsed_body.dig('rule', 'id')

    get '/api/omni/v1/routing-rules', headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['rules'].length).to eq(1)

    patch "/api/omni/v1/routing-rules/#{rule_id}", params: { enabled: false }, headers: sup_headers, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('rule', 'enabled')).to be(false)

    # Queue entries & manual dispatch endpoints
    contact = Contact.create!(account: workspace, name: 'Dispatch Visitor')
    ci = ContactInbox.create!(contact: contact, inbox: channel_config.inbox, source_id: SecureRandom.uuid)
    conv = Conversation.create!(account: workspace, inbox: channel_config.inbox, contact: contact, contact_inbox: ci)

    post '/api/omni/v1/routing/dispatch',
         params: { conversation_id: conv.id, workgroup_id: wg_id },
         headers: sup_headers,
         as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('queue_entry', 'workgroup_id')).to eq(wg_id)

    get '/api/omni/v1/queue-entries', headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['queue_entries'].length).to eq(1)

    post '/api/omni/v1/routing/dispatch', params: { workgroup_id: wg_id }, headers: sup_headers, as: :json
    expect(response).to have_http_status(:ok)

    delete "/api/omni/v1/routing-rules/#{rule_id}", headers: sup_headers
    expect(response).to have_http_status(:ok)
  end
end
