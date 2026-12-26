# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# ADR 0009, owner decision 2026-12-25: the workspace membership role is the only role. The Keycloak
# role neither lowers nor raises it, and without a membership it gives nothing.
RSpec.describe 'Omni API v1 — the membership role is the only role', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Role Demo') }
  let!(:other_workspace) { Account.create!(name: 'Other Role Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  # role nil: a Keycloak account without any omni_* role.
  def headers_for(role, sub:, workspace_id: workspace.id)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => "#{sub}@demo.local", 'name' => 'Role Demo',
                                          'omni_roles' => role ? ["omni_#{role}"] : [])
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace_id&.to_s }.compact
  end

  def member!(sub, role, account: workspace)
    user = User.find_by(email: "#{sub}@demo.local") || create(:user, email: "#{sub}@demo.local")
    AccountUser.find_or_create_by!(account: account, user: user) { |au| au.role = role == 'admin' ? :administrator : :agent }
    Omni::WorkspaceMembership.create!(account: account, user: user, role: role)
  end

  def set_timezone(headers, workspace_id: workspace.id)
    patch "/api/omni/v1/workspaces/#{workspace_id}/timezone", params: { timezone: 'Africa/Cairo' }, headers: headers, as: :json
  end

  it 'gives a person Admin in one workspace and Agent in another with the same token' do
    member!('role-dual', 'admin')
    member!('role-dual', 'agent', account: other_workspace)
    here = headers_for('agent', sub: 'role-dual')
    there = headers_for('agent', sub: 'role-dual', workspace_id: other_workspace.id)

    get '/api/omni/v1/me', headers: here
    expect(response.parsed_body['role']).to eq('admin')
    expect(response.parsed_body['workspaces'].to_h { |w| [w['id'], w['role']] })
      .to eq(workspace.id => 'admin', other_workspace.id => 'agent')
    set_timezone(here)
    expect(response).to have_http_status(:ok)

    get '/api/omni/v1/members', headers: there
    expect(response).to have_http_status(:forbidden)
    # An Admin elsewhere is still no Admin of this workspace.
    set_timezone(here, workspace_id: other_workspace.id)
    expect(response).to have_http_status(:forbidden)
  end

  it 'never raises a role when Keycloak says admin' do
    member!('role-agent', 'agent')
    promoted = headers_for('admin', sub: 'role-agent')

    get '/api/omni/v1/me', headers: promoted
    expect(response.parsed_body['role']).to eq('agent')
    set_timezone(promoted)
    expect(response).to have_http_status(:forbidden)
  end

  it 'lets a member in whose Keycloak account has no role at all' do
    member!('role-none', 'supervisor')

    get '/api/omni/v1/me', headers: headers_for(nil, sub: 'role-none')

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['role']).to eq('supervisor')
    expect(Omni::OidcIdentity.find_by!(subject: 'role-none').omni_role).to be_nil
  end

  it 'gives a token with omni_admin nothing without a membership' do
    # Removed from the only workspace this person had.
    member!('role-left', 'admin').update!(removed_at: Time.current)
    AccountUser.where(user: User.find_by!(email: 'role-left@demo.local')).delete_all

    [workspace.id, nil].each do |workspace_id|
      headers = headers_for('admin', sub: 'role-left', workspace_id: workspace_id)
      %w[members audit-logs campaigns agent-state inbox/conversations].each do |path|
        get "/api/omni/v1/#{path}", headers: headers
        expect(response).to have_http_status(:forbidden), "#{path}: HTTP #{response.status}"
      end
      set_timezone(headers)
      expect(response).to have_http_status(:forbidden)
    end
    expect(Omni::Rbac.effective_role(nil, 'admin')).to be_nil
  end

  # A sign-in with a role provisions the first membership (JIT); without a role it must not.
  it 'does not put an account without a role into the default workspace' do
    get '/api/omni/v1/me', headers: headers_for(nil, sub: 'role-stranger')

    expect(Omni::WorkspaceMembership.where(account_id: workspace.id)).not_to exist
    expect(AccountUser.where(account_id: workspace.id)).not_to exist
  end

  it 'opens the Realtime Monitor by the membership role' do
    member!('role-sup', 'supervisor')
    token = headers_for('agent', sub: 'role-sup')['Authorization'].delete_prefix('Bearer ')
    connection = double('ActionCableConnection', identifiers: [], logger: Rails.logger, server: ActionCable.server, transmissions: [])
    channel = Omni::MonitorChannel.new(connection, 'mon', { token: token, account_id: workspace.id })
    allow(channel).to receive(:stream_from)

    channel.subscribed

    expect(channel.send(:subscription_rejected?)).to be_falsey
  end

  # The one switch that brings the older rule back, for every service.
  describe 'with OMNI_KEYCLOAK_ROLE_CEILING=true', :keycloak_ceiling do
    it 'caps the membership role with the Keycloak role, and never raises it' do
      member!('role-capped', 'admin')
      get '/api/omni/v1/me', headers: headers_for('agent', sub: 'role-capped')
      expect(response.parsed_body['role']).to eq('agent')

      expect(Omni::Rbac.effective_role('agent', 'admin')).to eq('agent')
      expect(Omni::Rbac.effective_role('admin', nil)).to be_nil
      expect(Omni::Rbac.at_least?(Omni::Rbac.effective_role('admin', 'unknown_role'), 'collaborator')).to be(false)
    end
  end
end
