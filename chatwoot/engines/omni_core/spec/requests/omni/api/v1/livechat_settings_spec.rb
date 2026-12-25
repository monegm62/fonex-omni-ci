# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Livechat Settings [06] [49]', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Livechat Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'supervisor', email: 'lc.sup@demo.local', sub: 'sub-lc-sup')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  it 'reads and updates livechat general config, visibility toggles, not-ready reasons, and labels with RBAC' do
    sup_headers = auth_headers(role: 'supervisor')
    agent_headers = auth_headers(role: 'agent', email: 'lc.agent@demo.local', sub: 'sub-lc-agent')

    # Agent can read settings (to apply visibility toggles in UI)
    get '/api/omni/v1/livechat-settings', headers: agent_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('livechat_settings', 'livechat_history_duration_min')).to eq(1440)

    # Agent cannot modify settings, reasons, or labels (403)
    patch '/api/omni/v1/livechat-settings', params: { agent_disconnect_timeout_sec: 30 }, headers: agent_headers, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/livechat-settings/not-ready-reasons', params: { name: 'Break' }, headers: agent_headers, as: :json
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/livechat-settings/labels', params: { title: 'Price Issue' }, headers: agent_headers, as: :json
    expect(response).to have_http_status(:forbidden)

    # Supervisor updates general config + the three visibility toggles of their level
    patch '/api/omni/v1/livechat-settings',
          params: {
            agent_disconnect_timeout_sec: 45,
            livechat_history_duration_min: 720,
            default_handover_timeout_sec: 90,
            show_metadata: true,
            show_aggregated_sessions: true,
            show_all_filters: false
          },
          headers: sup_headers,
          as: :json
    expect(response).to have_http_status(:ok)
    # The workgroup limit binds supervisors, so only an Admin sets it (security review, finding 6).
    patch '/api/omni/v1/livechat-settings', params: { filter_by_assigned_workgroup: true },
                                            headers: auth_headers(role: 'admin', email: 'lc.admin@demo.local', sub: 'sub-lc-admin'),
                                            as: :json
    expect(response).to have_http_status(:ok)
    cfg = response.parsed_body['livechat_settings']
    expect(cfg['agent_disconnect_timeout_sec']).to eq(45)
    expect(cfg['livechat_history_duration_min']).to eq(720)
    expect(cfg['show_metadata']).to be(true)
    expect(cfg['show_aggregated_sessions']).to be(true)
    expect(cfg['show_all_filters']).to be(false)
    expect(cfg['filter_by_assigned_workgroup']).to be(true)
    expect(Omni::AuditLog.where(action: 'workspace.livechat_settings_updated')).to exist

    # Add & delete Not Ready Reason
    post '/api/omni/v1/livechat-settings/not-ready-reasons', params: { name: 'Pre-Break' }, headers: sup_headers, as: :json
    expect(response).to have_http_status(:created)
    reason_id = response.parsed_body.dig('reason', 'id')

    # Add Conversation Label with spaces & mixed case (matching [49]) and verify Chatwoot label slug sync
    post '/api/omni/v1/livechat-settings/labels',
         params: { title: 'Price Issue', color: '#FE7312' },
         headers: sup_headers,
         as: :json
    expect(response).to have_http_status(:created)
    label_id = response.parsed_body.dig('label', 'id')
    expect(response.parsed_body.dig('label', 'title')).to eq('Price Issue')
    expect(response.parsed_body.dig('label', 'slug')).to eq('price-issue')
    expect(Label.where(account_id: workspace.id, title: 'price-issue')).to exist

    delete "/api/omni/v1/livechat-settings/not-ready-reasons/#{reason_id}", headers: sup_headers
    expect(response).to have_http_status(:ok)

    delete "/api/omni/v1/livechat-settings/labels/#{label_id}", headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(Label.where(account_id: workspace.id, title: 'price-issue')).not_to exist
  end
end
