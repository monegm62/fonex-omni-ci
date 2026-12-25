# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Owner decision (old-phases review item 4): the workspace membership role is the product's,
# and the Keycloak token role is a ceiling on it. A demotion in Keycloak applies at the next
# request; a promotion in Keycloak never raises the workspace role.
RSpec.describe 'Omni API v1 — Keycloak role is a ceiling on the workspace role', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Ceiling Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def token_for(role, sub:, email:)
    OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => 'Ceiling Demo', 'omni_roles' => ["omni_#{role}"])
  end

  def headers_for(token)
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
  end

  def membership_for(email)
    Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user: User.find_by!(email: email))
  end

  it 'takes admin away at once when Keycloak demotes the user, without touching the membership' do
    email = 'ceiling.admin@demo.local'
    admin_h = headers_for(token_for('admin', sub: 'sub-ceiling-admin', email: email))
    get '/api/omni/v1/me', headers: admin_h
    expect(response.parsed_body['role']).to eq('admin')
    patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: 'Africa/Cairo' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)

    demoted_h = headers_for(token_for('agent', sub: 'sub-ceiling-admin', email: email))
    get '/api/omni/v1/me', headers: demoted_h
    expect(response.parsed_body['role']).to eq('agent')
    expect(response.parsed_body['permissions']['setup']).to be(false)
    expect(response.parsed_body['workspaces'].first['role']).to eq('agent')
    patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: 'UTC' }, headers: demoted_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # The product's membership role is kept: restoring the token restores admin.
    expect(membership_for(email).role).to eq('admin')
    get '/api/omni/v1/me', headers: admin_h
    expect(response.parsed_body['role']).to eq('admin')
  end

  it 'never raises the workspace role when Keycloak promotes the user' do
    email = 'ceiling.agent@demo.local'
    get '/api/omni/v1/me', headers: headers_for(token_for('agent', sub: 'sub-ceiling-agent', email: email))
    expect(membership_for(email).role).to eq('agent')

    promoted_h = headers_for(token_for('admin', sub: 'sub-ceiling-agent', email: email))
    get '/api/omni/v1/me', headers: promoted_h
    expect(response.parsed_body['role']).to eq('agent')
    patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: 'UTC' }, headers: promoted_h, as: :json
    expect(response).to have_http_status(:forbidden)
    expect(membership_for(email).role).to eq('agent')
  end

  it 'rejects the Realtime Monitor stream when Keycloak demotes a supervisor' do
    email = 'ceiling.sup@demo.local'
    sup_token = token_for('supervisor', sub: 'sub-ceiling-sup', email: email)
    get '/api/omni/v1/me', headers: headers_for(sup_token)
    expect(membership_for(email).role).to eq('supervisor')

    fake_conn = double('ActionCableConnection', identifiers: [], logger: Rails.logger, server: ActionCable.server, transmissions: [])
    demoted_token = token_for('agent', sub: 'sub-ceiling-sup', email: email)
    channel = Omni::MonitorChannel.new(fake_conn, 'mon', { token: demoted_token, account_id: workspace.id })
    allow(channel).to receive(:stream_from)
    channel.subscribed
    expect(channel.send(:subscription_rejected?)).to be(true)
  end
end
