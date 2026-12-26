# frozen_string_literal: true

require_relative '../../../../omni_invitation_helper'

RSpec.describe 'Omni API v1 — the invited person (Phase 11 S2)', type: :request do
  include_context 'with invitations'

  let(:mine) { '/api/omni/v1/me/invitations' }

  def pending_for(headers)
    get mine, headers: headers
    response.parsed_body['invitations']
  end

  def answer(verb, email, headers:, account: workspace)
    post "#{mine}/#{invitation_for(email, account: account).id}/#{verb}", headers: headers, as: :json
  end

  def claim(token, headers)
    post "#{mine}/claim", params: { token: token }, headers: headers, as: :json
  end

  describe 'a person with a verified e-mail' do
    let(:headers) { person_headers('guest@demo.local') }

    it 'signs in without a workspace, sees the invitation, accepts, and is a member from then on' do
      invite('guest@demo.local', role: 'supervisor')

      get '/api/omni/v1/me', headers: headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body).to include('role' => nil, 'active_workspace' => nil, 'workspaces' => [],
                                              'pending_invitations_count' => 1)
      expect(pending_for(headers).sole).to include('workspace_name' => 'Acme Invite Demo', 'role' => 'supervisor',
                                                   'inviter_name' => 'Inviter Demo')
      user = User.find_by!(email: 'guest@demo.local')
      expect(Omni::WorkspaceMembership.where(user_id: user.id)).not_to exist

      answer('accept', 'guest@demo.local', headers: headers)

      expect(response.parsed_body['workspace']).to eq('id' => workspace.id, 'name' => 'Acme Invite Demo')
      get '/api/omni/v1/me', headers: headers
      expect(response.parsed_body).to include('role' => 'supervisor', 'pending_invitations_count' => 0)
      expect(AccountUser.find_by!(account: workspace, user: user).role).to eq('agent')
      expect(invitation_for('guest@demo.local')).to have_attributes(state: 'accepted', accepted_user_id: user.id)
      expect(Omni::AuditLog.find_by!(action: 'invitation.accepted')).to have_attributes(account_id: workspace.id, actor_user_id: user.id)
    end

    it 'opens nothing but their own profile, workspaces and invitations before that' do
      invite('guest@demo.local', role: 'admin')
      paths = %w[members invitations audit-logs contacts inbox/conversations agent-state channels faqs tickets mentions business-info]
      paths.each do |path|
        [headers, headers.merge('X-Omni-Workspace-Id' => workspace.id.to_s)].each do |sent|
          get "/api/omni/v1/#{path}", headers: sent
          expect(response).to have_http_status(:forbidden), "#{path}: HTTP #{response.status}"
        end
      end
      get '/api/omni/v1/workspaces', headers: headers
      expect(response.parsed_body['workspaces']).to eq([])
      patch '/api/omni/v1/me/preferences', params: { preferred_locale: 'ar' }, headers: headers, as: :json
      expect(response).to have_http_status(:ok)
      post '/api/omni/v1/auth/logout', headers: headers
      expect(response).to have_http_status(:ok)
    end

    it 'cannot answer twice, whichever the second answer is' do
      invite('guest@demo.local')
      answer('accept', 'guest@demo.local', headers: headers)
      expect(response).to have_http_status(:ok)

      %w[accept reject].each do |verb|
        answer(verb, 'guest@demo.local', headers: headers)
        expect(response).to have_http_status(:gone)
      end
      expect(invitation_for('guest@demo.local').state).to eq('accepted')
      expect(Omni::AuditLog.where(action: 'invitation.accepted').count).to eq(1)
    end

    it 'rejects, which makes no member, and finds it in the Rejected tab' do
      invite('guest@demo.local')
      answer('reject', 'guest@demo.local', headers: headers)

      expect(response).to have_http_status(:ok)
      expect(Omni::WorkspaceMembership.where(account_id: workspace.id).count).to eq(1)
      expect(pending_for(headers)).to eq([])
      get mine, params: { state: 'rejected' }, headers: headers
      expect(response.parsed_body['invitations'].size).to eq(1)
      expect(Omni::AuditLog.where(action: 'invitation.rejected')).to exist
    end

    it 'finds an invitation dead when it expired or its inviter is no Admin any more' do
      invite('guest@demo.local')
      invitation = invitation_for('guest@demo.local')
      expect(pending_for(headers).size).to eq(1)
      inviter = Omni::WorkspaceMembership.find_by!(account: workspace, user_id: invitation.inviter_user_id)

      [
        [-> { invitation.update_columns(expires_at: 1.second.ago) }, -> { invitation.update_columns(expires_at: 1.hour.from_now) }],
        [-> { inviter.update_columns(removed_at: Time.current) }, -> { inviter.update_columns(removed_at: nil) }],
        [-> { inviter.update_columns(role: 'supervisor') }, -> { inviter.update_columns(role: 'admin') }],
        [-> { workspace.suspended! }, -> { workspace.active! }]
      ].each do |break_it, mend|
        break_it.call
        expect(pending_for(headers)).to eq([])
        answer('accept', 'guest@demo.local', headers: headers)
        expect(response).to have_http_status(:gone)
        mend.call
      end
      answer('accept', 'guest@demo.local', headers: headers)
      expect(response).to have_http_status(:ok)
    end

    it 'comes back as a removed member with the invited role, not the old one' do
      membership = member!('guest@demo.local', 'admin')
      membership.update!(removed_at: 1.day.ago)
      AccountUser.where(user_id: membership.user_id).delete_all
      invite('guest@demo.local', role: 'agent')
      allow(Omni::AccessInvalidation).to receive(:publish!)

      get '/api/omni/v1/me', headers: headers
      expect(response.parsed_body['role']).to be_nil
      answer('accept', 'guest@demo.local', headers: headers)

      expect(membership.reload).to have_attributes(role: 'agent', removed_at: nil)
      expect(AccountUser.find_by!(account: workspace, user_id: membership.user_id).role).to eq('agent')
      expect(Omni::AccessInvalidation).to have_received(:publish!)
        .with(account_id: workspace.id, user_id: membership.user_id, reason: 'reactivated')
    end

    it 'keeps the role an Admin gave meanwhile, so an old invitation cannot change it' do
      invite('guest@demo.local', role: 'admin')
      membership = member!('guest@demo.local', 'agent')

      answer('accept', 'guest@demo.local', headers: headers)

      expect(membership.reload.role).to eq('agent')
    end

    it 'holds another role in each workspace', :links_for_many do
      other = Account.create!(name: 'Northstar Invite Demo')
      invite('guest@demo.local', role: 'admin')
      invite('guest@demo.local', role: 'agent', headers: member_headers('north@demo.local', 'admin', account: other))
      [workspace, other].each { |account| answer('accept', 'guest@demo.local', headers: headers, account: account) }

      get '/api/omni/v1/workspaces', headers: headers
      expect(response.parsed_body['workspaces'].to_h { |w| [w['id'], w['role']] }).to eq(workspace.id => 'admin', other.id => 'agent')
      chatwoot_roles = AccountUser.where(user: User.find_by!(email: 'guest@demo.local')).to_h { |row| [row.account_id, row.role] }
      expect(chatwoot_roles).to eq(workspace.id => 'administrator', other.id => 'agent')
    end
  end

  describe 'other people' do
    it 'cannot see, claim, accept or reject an invitation for another e-mail, even with the link' do
      token = invite_token('guest@demo.local', role: 'admin')

      # The Admin opening their own link, and a stranger who found it.
      [admin_headers, member_headers('stranger@demo.local', 'agent', account: Account.create!(name: 'Stranger Demo'))].each do |headers|
        expect(pending_for(headers)).to eq([])
        claim(token, headers)
        expect(response.parsed_body['error']).to eq('wrong_email')
        %w[accept reject].each do |verb|
          answer(verb, 'guest@demo.local', headers: headers)
          expect(response).to have_http_status(:not_found)
        end
      end
      expect(invitation_for('guest@demo.local')).to have_attributes(state: 'pending', claimed_user_id: nil)
    end

    it 'goes by the verified e-mail in the token, never by the stored one', :links_for_many do
      # They changed their address in Keycloak after the first sign-in; the stored one stayed.
      member!('old.address@demo.local', 'agent', account: Account.create!(name: 'Moved Demo'))
      get '/api/omni/v1/me', headers: person_headers('old.address@demo.local', sub: 'sub-moved')
      invite('old.address@demo.local')
      invite('new.address@demo.local')

      seen = pending_for(person_headers('new.address@demo.local', sub: 'sub-moved'))

      expect(seen.pluck('id')).to eq([invitation_for('new.address@demo.local').id])
    end
  end

  describe 'an account whose e-mail is not verified (made by a copied link)' do
    let(:unproven) { person_headers('guest@demo.local', sub: 'kc-guest', 'email_verified' => false) }

    it 'may sign in once an invitation made it, but sees nothing before it presents the token' do
      token = invite_token('guest@demo.local')
      get '/api/omni/v1/me', headers: unproven
      expect(response).to have_http_status(:forbidden)

      invitation_for('guest@demo.local').update!(keycloak_user_id: 'kc-guest')
      get '/api/omni/v1/me', headers: unproven
      expect(response.parsed_body).to include('role' => nil, 'pending_invitations_count' => 0)
      answer('accept', 'guest@demo.local', headers: unproven)
      expect(response).to have_http_status(:not_found)

      claim(token, unproven)
      expect(response).to have_http_status(:ok)
      answer('accept', 'guest@demo.local', headers: unproven)
      expect(response).to have_http_status(:ok)
      get '/api/omni/v1/me', headers: unproven
      expect(response.parsed_body['role']).to eq('agent')
    end

    it 'never sees what other workspaces sent to that address', :links_for_many do
      other = Account.create!(name: 'Northstar Invite Demo')
      invite('guest@demo.local', role: 'admin', headers: member_headers('north@demo.local', 'admin', account: other))
      token = invite_token('guest@demo.local')
      invitation_for('guest@demo.local').update!(keycloak_user_id: 'kc-guest')

      claim(token, unproven)

      expect(pending_for(unproven).pluck('workspace_name')).to eq(['Acme Invite Demo'])
      answer('accept', 'guest@demo.local', headers: unproven, account: other)
      expect(response).to have_http_status(:not_found)
    end

    it 'never becomes a person who is known here already', :links_for_many do
      other = Account.create!(name: 'Northstar Invite Demo')
      member!('guest@demo.local', 'admin', account: other)
      invite('guest@demo.local')
      invitation_for('guest@demo.local').update!(keycloak_user_id: 'kc-guest')

      get '/api/omni/v1/me', headers: unproven.merge('X-Omni-Workspace-Id' => other.id.to_s)

      expect(response).to have_http_status(:forbidden)
      expect(Omni::OidcIdentity.where(subject: 'kc-guest')).not_to exist
    end
  end

  describe 'POST /me/invitations/claim' do
    let(:headers) { person_headers('guest@demo.local') }

    it 'gives one answer for every dead token' do
      dead = [invite_token('guest@demo.local')]
      invitation_for('guest@demo.local').destroy!
      dead << invite_token('guest@demo.local')
      invitation_for('guest@demo.local').update_columns(expires_at: 1.minute.ago)
      dead << invite_token('guest@demo.local')
      answer('accept', 'guest@demo.local', headers: headers)
      dead << 'made-up' << ''

      bodies = dead.map do |token|
        claim(token, headers)
        [response.status, response.body]
      end

      expect(bodies.uniq).to eq([[410, { error: 'invitation_expired', message: 'This link has expired' }.to_json]])
    end

    it 'is tied to the first person who presents it' do
      token = invite_token('guest@demo.local')
      claim(token, headers)
      2.times { claim(token, headers) }
      expect(response).to have_http_status(:ok)

      # A second account with the same address in its token.
      Omni::OidcIdentity.create!(user: create(:user), issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: 'kc-second',
                                 omni_role: nil, last_synced_at: Time.current)
      claim(token, person_headers('guest@demo.local', sub: 'kc-second', 'email_verified' => false))
      expect(response).to have_http_status(:gone)
    end

    it 'keeps the token out of the log' do
      token = invite_token('guest@demo.local')
      log = logged { claim(token, headers) }

      expect(log).to include('me/invitations/claim')
      expect(log).not_to include(token)
    end
  end

  it 'does not let a stranger in, nor leave a trace of them' do
    get '/api/omni/v1/me', headers: person_headers('stranger@demo.local')

    expect(response).to have_http_status(:forbidden)
    expect(User.where(email: 'stranger@demo.local')).not_to exist
  end
end
