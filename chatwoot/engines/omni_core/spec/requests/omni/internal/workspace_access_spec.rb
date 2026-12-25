# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Phase 7 S1: omni-ai resolves a browser user's workspace role through this
# service-to-service endpoint.
RSpec.describe 'Omni internal API — workspace access', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Internal') }
  let!(:other_workspace) { Account.create!(name: 'Other Internal') }
  let(:secret) { 'internal-spec-secret-0123456789abcdef' }
  let(:flows_secret) { 'internal-flows-spec-secret-0123456789ab' }
  let(:issuer) { 'http://localhost:8088/auth/realms/fonex-omni' }

  around do |example|
    prev_secret = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', nil)
    prev_flows_secret = ENV.fetch('OMNI_FLOWS_SERVICE_TOKEN_SECRET', nil)
    prev_ws = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = secret
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = flows_secret
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = prev_secret
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = prev_flows_secret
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
                                       'timezone' => 'Africa/Cairo')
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

  it 'returns the membership role, capped by the Keycloak role only with the switch on' do
    user = provision_supervisor
    Omni::WorkspaceMembership.find_by!(account: workspace, user: user).update!(role: 'admin')
    ask = lambda do
      get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-internal-sup' },
                                                    headers: service_headers(workspace.id)
      response.parsed_body['role']
    end

    expect(ask.call).to eq('admin')
    allow(Omni::Rbac).to receive(:keycloak_ceiling?).and_return(true)
    expect(ask.call).to eq('supervisor')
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

  describe 'omni-flows separate signing secret isolation' do
    it 'accepts an omni-flows token signed with the flows secret on workspace-access' do
      user = provision_supervisor

      get '/api/omni/internal/v1/workspace-access',
          params: { iss: issuer, sub: 'sub-internal-sup' },
          headers: service_headers(workspace.id, issuer: 'omni-flows', key: flows_secret)
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body).to eq('account_id' => workspace.id, 'user_id' => user.id, 'role' => 'supervisor',
                                         'timezone' => 'Africa/Cairo')
    end

    it 'ignores surrounding whitespace in the flows secret, as omni-flows does' do
      provision_supervisor
      ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = "#{flows_secret}\n"

      get '/api/omni/internal/v1/workspace-access',
          params: { iss: issuer, sub: 'sub-internal-sup' },
          headers: service_headers(workspace.id, issuer: 'omni-flows', key: flows_secret)
      expect(response).to have_http_status(:ok)
    end

    it 'rejects an omni-flows token signed with the shared secret' do
      provision_supervisor

      get '/api/omni/internal/v1/workspace-access',
          params: { iss: issuer, sub: 'sub-internal-sup' },
          headers: service_headers(workspace.id, issuer: 'omni-flows', key: secret)
      expect(response).to have_http_status(:unauthorized)
    end

    it 'rejects an omni-ai token signed with the flows secret' do
      provision_supervisor

      get '/api/omni/internal/v1/workspace-access',
          params: { iss: issuer, sub: 'sub-internal-sup' },
          headers: service_headers(workspace.id, issuer: 'omni-ai', key: flows_secret)
      expect(response).to have_http_status(:unauthorized)
    end

    it 'rejects an omni-flows token when OMNI_FLOWS_SERVICE_TOKEN_SECRET is empty' do
      provision_supervisor
      ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = ''

      get '/api/omni/internal/v1/workspace-access',
          params: { iss: issuer, sub: 'sub-internal-sup' },
          headers: service_headers(workspace.id, issuer: 'omni-flows', key: flows_secret)
      expect(response).to have_http_status(:unauthorized)
    end

    it 'refuses a valid omni-flows token on all omni-ai-only internal controllers' do
      flows_hdr = service_headers(workspace.id, issuer: 'omni-flows', key: flows_secret)

      post '/api/omni/internal/v1/ai_messages', headers: flows_hdr
      expect(response).to have_http_status(:unauthorized)

      post '/api/omni/internal/v1/ai_tools/add_label', headers: flows_hdr
      expect(response).to have_http_status(:unauthorized)

      get '/api/omni/internal/v1/ai_extraction/conversations', headers: flows_hdr
      expect(response).to have_http_status(:unauthorized)

      put '/api/omni/internal/v1/conversation_insights/1', headers: flows_hdr
      expect(response).to have_http_status(:unauthorized)

      get '/api/omni/internal/v1/workspace-switches', headers: flows_hdr
      expect(response).to have_http_status(:unauthorized)
    end

    it 'refuses to validate if the shared and flows secrets are equal' do
      expect do
        Omni::ServiceToken.validate!(
          env: { 'OMNI_SERVICE_TOKEN_SECRET' => secret, 'OMNI_FLOWS_SERVICE_TOKEN_SECRET' => secret }
        )
      end.to raise_error(Omni::ServiceToken::ConfigurationError, /must differ/)
    end
  end
end
