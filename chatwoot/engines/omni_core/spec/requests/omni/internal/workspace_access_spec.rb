# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 S1: omni-ai resolves a browser user's workspace role through this
# service-to-service endpoint.
RSpec.describe 'Omni internal API — workspace access', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Internal') }
  let!(:other_workspace) { Account.create!(name: 'Other Internal') }
  let(:secret) { 'internal-spec-secret' }
  let(:issuer) { 'http://localhost:8088/auth/realms/fonex-omni' }

  around do |example|
    prev_secret = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', nil)
    prev_ws = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = secret
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = prev_secret
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev_ws
  end

  def provision_supervisor
    token = OmniJwtTestHelper.build_token('sub' => 'sub-internal-sup', 'email' => 'internal.sup@demo.local',
                                          'name' => 'Internal Sup', 'omni_roles' => ['omni_supervisor'])
    get '/api/omni/v1/me', headers: { 'Authorization' => "Bearer #{token}" }
    User.find_by!(email: 'internal.sup@demo.local')
  end

  def service_headers(account_id, issuer: 'omni-ai', audience: 'omni-core', key: secret)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: audience,
                                                            account_id: account_id, secret: key)}" }
  end

  it 'returns the user and role for a member of the token workspace' do
    user = provision_supervisor

    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                  headers: service_headers(workspace.id)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('account_id' => workspace.id, 'user_id' => user.id, 'role' => 'supervisor',
                                       'timezone' => 'UTC')
  end

  # Phase 7 S7 review (wayfinder #23): AI analytics days follow the workspace time zone, read
  # here so omni-ai needs no second call.
  it "returns the workspace's time zone" do
    provision_supervisor
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')

    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                  headers: service_headers(workspace.id)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['timezone']).to eq('Africa/Cairo')
  end

  it 'matches the subject only under its own issuer' do
    provision_supervisor

    get '/api/omni/internal/v1/workspace-access', params: { iss: 'https://other-realm.example.test', sub: 'sub-internal-sup' },
                                                  headers: service_headers(workspace.id)
    expect(response).to have_http_status(:not_found)
  end

  it 'refuses a missing, foreign or mis-addressed token and a workspace the user is not in' do
    provision_supervisor

    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' }
    expect(response).to have_http_status(:unauthorized)
    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                  headers: service_headers(workspace.id, key: 'wrong-secret')
    expect(response).to have_http_status(:unauthorized)
    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                  headers: service_headers(workspace.id, issuer: 'omni-core')
    expect(response).to have_http_status(:unauthorized)
    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                  headers: service_headers(other_workspace.id)
    expect(response).to have_http_status(:not_found)
    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'no-such-subject' },
                                                  headers: service_headers(workspace.id)
    expect(response).to have_http_status(:not_found)
  end
end
