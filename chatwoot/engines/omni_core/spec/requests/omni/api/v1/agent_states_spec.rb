# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Agent States, Heartbeat, Disconnect Timeout & Logs', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Presence Demo') }
  let!(:break_reason) { Omni::NotReadyReason.create!(account: workspace, name: 'Lunch Break', position: 1) }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'agent', email: 'st.agent@demo.local', sub: 'sub-st-agent')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  it 'manages Ready/Not Ready/Offline transitions, heartbeat, disconnect timeout sweep, supervisor set-offline, and logs' do
    Omni::WorkspaceSetting.create!(account: workspace, agent_disconnect_timeout_sec: 30)
    agent_headers = auth_headers(role: 'agent')
    sup_headers = auth_headers(role: 'supervisor', email: 'st.sup@demo.local', sub: 'sub-st-sup')

    # Initial state is offline
    get '/api/omni/v1/agent-state', headers: agent_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'state')).to eq('offline')
    expect(response.parsed_body['not_ready_reasons'].first['name']).to eq('Lunch Break')

    # Switching to not_ready without reason -> 422
    patch '/api/omni/v1/agent-state', params: { state: 'not_ready' }, headers: agent_headers, as: :json
    expect(response).to have_http_status(:unprocessable_entity)

    # Switching to ready succeeds and records state log
    patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: agent_headers, as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'state')).to eq('ready')

    # Heartbeat refreshes last_heartbeat_at
    post '/api/omni/v1/agent-state/heartbeat', headers: agent_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'last_heartbeat_at')).to be_present

    # Switching to not_ready with valid reason succeeds and closes previous ready log
    patch '/api/omni/v1/agent-state',
          params: { state: 'not_ready', not_ready_reason_id: break_reason.id },
          headers: agent_headers,
          as: :json
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'not_ready_reason_name')).to eq('Lunch Break')

    # Simulate browser close -> last_heartbeat_at older than 30s -> AgentDisconnectSweepJob marks disconnected
    agent_user = User.find_by!(email: 'st.agent@demo.local')
    state_rec = Omni::AgentState.find_by!(account_id: workspace.id, user_id: agent_user.id)
    state_rec.update!(state: 'ready', last_heartbeat_at: 45.seconds.ago, since: 45.seconds.ago)

    Omni::AgentDisconnectSweepJob.perform_now(workspace.id)
    expect(state_rec.reload.state).to eq('disconnected')
    expect(state_rec.disconnected_at).to be_present

    # Agent cannot list all states or set another member offline (403)
    get '/api/omni/v1/agent-states', headers: agent_headers
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/agent-states/#{agent_user.id}/set-offline", headers: agent_headers
    expect(response).to have_http_status(:forbidden)

    # Supervisor lists agent states and forces agent offline
    get '/api/omni/v1/agent-states', headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['agent_states'].first['state']).to eq('disconnected')

    post "/api/omni/v1/agent-states/#{agent_user.id}/set-offline", headers: sup_headers
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('agent_state', 'state')).to eq('offline')
    expect(Omni::AuditLog.where(action: 'agent.set_offline')).to exist

    # Full state log recorded with previous_state, source, and duration_sec
    get '/api/omni/v1/agent-state-logs', headers: agent_headers
    expect(response).to have_http_status(:ok)
    sources = response.parsed_body['logs'].map { |l| l['source'] }
    expect(sources).to include('user', 'disconnect_timeout', 'supervisor')
  end
end
