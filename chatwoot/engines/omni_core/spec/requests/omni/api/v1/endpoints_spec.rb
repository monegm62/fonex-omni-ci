# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Auth, Me, Workspaces, Audit Logs, Health', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Demo') }
  let!(:other_workspace) { Account.create!(name: 'Restricted Workspace Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role:, email:, sub:, workspace_id: nil, extra_claims: {})
    claims = {
      'sub' => sub,
      'email' => email,
      'name' => "#{role ? role.capitalize : 'Realm'} Demo",
      'omni_roles' => role ? ["omni_#{role}"] : []
    }.merge(extra_claims)
    token = OmniJwtTestHelper.build_token(claims)
    headers = { 'Authorization' => "Bearer #{token}" }
    headers['X-Omni-Workspace-Id'] = workspace_id.to_s if workspace_id
    headers
  end

  describe 'GET /api/omni/v1/health' do
    it 'returns basic status without authentication' do
      get '/api/omni/v1/health'
      expect(response).to have_http_status(:ok).or have_http_status(:service_unavailable)
      body = response.parsed_body
      expect(body['service']).to eq('omni-core')
      expect(body).not_to have_key('services')
    end

    it 'returns the detailed service list to the installation owner' do
      allow_any_instance_of(Omni::HealthAggregator).to receive(:probe_http).and_return(
        { name: 'mock', status: 'ok', version: '0.1.0' }
      )
      headers = auth_headers(role: 'admin', email: 'health@demo.local', sub: 'sub-health-1')
      get '/api/omni/v1/health', headers: headers
      expect(response.parsed_body).not_to have_key('services')
      Omni::Installation.current.update!(owner_user_id: User.find_by!(email: 'health@demo.local').id)
      get '/api/omni/v1/health', headers: headers

      body = response.parsed_body
      expect(body['services']).to be_an(Array)
      expect(body['services'].map { |s| s['name'] }).to include('omni-core', 'omni-ai', 'omni-flows', 'omni-voice')
    end
  end

  describe 'OIDC security enforcement (403 checks)' do
    it 'rejects tokens with unverified email (403) and does not link an existing user' do
      existing = User.create!(
        email: 'protected@demo.local',
        name: 'Protected Demo',
        password: 'Password123!',
        confirmed_at: Time.current
      )
      AccountUser.create!(account: workspace, user: existing, role: :administrator)

      headers = auth_headers(
        role: 'admin',
        email: 'protected@demo.local',
        sub: 'sub-unverified-attacker',
        extra_claims: { 'email_verified' => false }
      )
      get '/api/omni/v1/me', headers: headers

      expect(response).to have_http_status(:forbidden)
      expect(Omni::OidcIdentity.where(user_id: existing.id)).not_to exist
    end

    it 'rejects realm users with no omni_* role (403) and does not auto-join any workspace' do
      headers = auth_headers(
        role: nil,
        email: 'plain.realm.user@demo.local',
        sub: 'sub-plain-realm-user',
        extra_claims: { 'realm_access' => { 'roles' => ['offline_access'] } }
      )
      get '/api/omni/v1/me', headers: headers

      expect(response).to have_http_status(:forbidden)
      expect(User.find_by(email: 'plain.realm.user@demo.local')).to be_nil
      expect(Omni::WorkspaceMembership.count).to eq(0)
    end

    it 'rejects users with no workspace membership when OMNI_DEFAULT_WORKSPACE_ID is unset (403)' do
      ENV.delete('OMNI_DEFAULT_WORKSPACE_ID')
      headers = auth_headers(role: 'agent', email: 'unassigned@demo.local', sub: 'sub-unassigned-1')
      get '/api/omni/v1/me', headers: headers

      expect(response).to have_http_status(:forbidden)
      expect(User.find_by(email: 'unassigned@demo.local')).to be_nil
    end
  end

  describe 'GET /api/omni/v1/me & PATCH /api/omni/v1/me/preferences' do
    it 'returns 401 when Authorization header is missing' do
      get '/api/omni/v1/me'
      expect(response).to have_http_status(:unauthorized)
    end

    it 'returns mapped Chatwoot user, role, permissions, workspaces, and default branding' do
      headers = auth_headers(role: 'admin', email: 'me.admin@demo.local', sub: 'sub-me-1')
      get '/api/omni/v1/me', headers: headers

      expect(response).to have_http_status(:ok)
      body = response.parsed_body
      expect(body.dig('user', 'email')).to eq('me.admin@demo.local')
      expect(body.dig('user', 'chatwoot_user_id')).to be_a(Integer)
      expect(body['role']).to eq('admin')
      expect(body.dig('branding', 'primary_color')).to eq('#1B2559')
      expect(body.dig('active_workspace', 'name')).to eq('Acme Demo')
    end

    it 'persists valid preferred_locale and rejects invalid locale' do
      headers = auth_headers(role: 'agent', email: 'me.agent@demo.local', sub: 'sub-me-2')

      patch '/api/omni/v1/me/preferences', params: { preferred_locale: 'ar' }, headers: headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('user', 'preferred_locale')).to eq('ar')

      patch '/api/omni/v1/me/preferences', params: { preferred_locale: 'fr' }, headers: headers
      expect(response).to have_http_status(:unprocessable_entity)
    end
  end

  describe 'GET /api/omni/v1/workspaces & PATCH /api/omni/v1/workspaces/:id/branding (RBAC)' do
    it 'allows admin to update branding and writes an audit log' do
      headers = auth_headers(role: 'admin', email: 'brand.admin@demo.local', sub: 'sub-brand-admin')

      patch "/api/omni/v1/workspaces/#{workspace.id}/branding",
            params: { primary_color: '#115566', product_name: 'Fonex Custom' },
            headers: headers

      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('branding', 'primary_color')).to eq('#115566')
      expect(Omni::AuditLog.where(action: 'workspace.branding_updated')).to exist
    end

    it 'rejects invalid hex color with 422' do
      headers = auth_headers(role: 'admin', email: 'brand.admin2@demo.local', sub: 'sub-brand-admin2')
      patch "/api/omni/v1/workspaces/#{workspace.id}/branding",
            params: { primary_color: 'not-a-color' },
            headers: headers
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'forbids supervisor and agent from updating workspace branding (403)' do
      sup_headers = auth_headers(role: 'supervisor', email: 'brand.sup@demo.local', sub: 'sub-brand-sup')
      patch "/api/omni/v1/workspaces/#{workspace.id}/branding",
            params: { primary_color: '#112233' },
            headers: sup_headers
      expect(response).to have_http_status(:forbidden)

      agent_headers = auth_headers(role: 'agent', email: 'brand.agent@demo.local', sub: 'sub-brand-agent')
      patch "/api/omni/v1/workspaces/#{workspace.id}/branding",
            params: { primary_color: '#112233' },
            headers: agent_headers
      expect(response).to have_http_status(:forbidden)
    end

    it 'forbids accessing a workspace the user is not a member of (403)' do
      headers = auth_headers(role: 'admin', email: 'ws.scoped@demo.local', sub: 'sub-ws-scoped', workspace_id: other_workspace.id)
      get '/api/omni/v1/me', headers: headers
      expect(response).to have_http_status(:forbidden)
    end

    it 'filters workspaces list via ?q=' do
      headers = auth_headers(role: 'admin', email: 'ws.list@demo.local', sub: 'sub-ws-list')
      get '/api/omni/v1/workspaces', params: { q: 'acme' }, headers: headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['workspaces'].length).to eq(1)
    end
  end

  describe 'GET /api/omni/v1/audit-logs (RBAC) & POST /api/omni/v1/auth/logout' do
    it 'allows admin to view audit logs and forbids supervisor and agent (403)' do
      admin_headers = auth_headers(role: 'admin', email: 'audit.admin@demo.local', sub: 'sub-audit-admin')
      post '/api/omni/v1/auth/logout', headers: admin_headers
      expect(response).to have_http_status(:ok)

      get '/api/omni/v1/audit-logs', headers: admin_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['audit_logs'].map { |l| l['action'] }).to include('auth.logout')

      sup_headers = auth_headers(role: 'supervisor', email: 'audit.sup@demo.local', sub: 'sub-audit-sup')
      get '/api/omni/v1/audit-logs', headers: sup_headers
      expect(response).to have_http_status(:forbidden)

      agent_headers = auth_headers(role: 'agent', email: 'audit.agent@demo.local', sub: 'sub-audit-agent')
      get '/api/omni/v1/audit-logs', headers: agent_headers
      expect(response).to have_http_status(:forbidden)
    end
  end
end
