# frozen_string_literal: true

require_relative '../../../../omni_invitation_helper'

RSpec.describe 'Omni API v1 — an Admin invites people (Phase 11 S2)', type: :request do
  include_context 'with invitations'

  let(:url) { '/api/omni/v1/invitations' }

  def resend(invitation, headers: admin_headers)
    post "#{url}/#{invitation.id}/resend", headers: headers, as: :json
  end

  describe 'POST /invitations' do
    it 'makes an invitation and nothing else, and hands the link over once' do
      admin_headers
      body = nil
      expect { body = invite('new.person@demo.local', role: 'supervisor') }
        .to change(User, :count).by(0).and change(Omni::WorkspaceMembership, :count).by(0)

      expect(response).to have_http_status(:created)
      expect(response.headers['Cache-Control']).to include('no-store')
      expect(body['invitation']).to include('name' => 'Invited Demo', 'email' => 'new.person@demo.local', 'role' => 'supervisor',
                                            'status' => 'pending')
      expect(body['email_sent']).to be(false)
      expect(body['link']).to match(%r{\Ahttps://omni\.demo\.test/app/invitation#[\w-]{43}\z})
      expect(invitation_for('new.person@demo.local').expires_at).to be_within(1.minute).of(24.hours.from_now)

      get url, headers: admin_headers
      expect(response.body).not_to include('link', 'token')
    end

    it 'keeps only the digest of the token, in the row, the audit log and the log' do
      admin_headers
      token = nil
      log = logged { token = invite_token('secret.person@demo.local') }

      row = invitation_for('secret.person@demo.local')
      expect(row.token_digest).to eq(Digest::SHA256.hexdigest(token))
      expect(row.attributes.to_json).not_to include(token)
      expect(Omni::AuditLog.all.map { |a| a.attributes.to_json }.join).not_to include(token)
      expect(log).to include('/api/omni/v1/invitations')
      expect(log).not_to include(token)
    end

    it 'answers the same for an address known elsewhere and an unknown one, without asking Keycloak', :links_for_many do
      known = Account.create!(name: 'Other Invite Demo')
      member!('known.elsewhere@demo.local', 'admin', account: known, name: 'Real Name')

      answers = %w[known.elsewhere@demo.local nobody.knows@demo.local].map do |email|
        body = invite(email)
        [response.status, body['invitation'].except('id', 'email', 'expires_at', 'created_at'), body.keys]
      end

      expect(answers.uniq.size).to eq(1)
      expect(response.body).not_to include('Real Name')
      expect(a_request(:any, /keycloak\.test/)).not_to have_been_made
    end

    it 'speaks only about this workspace when it refuses' do
      member!('colleague@demo.local', 'agent')

      expect(invite('colleague@demo.local')['message']).to eq('Email already exists')
      invite('twice@demo.local')
      expect(invite('TWICE@demo.local')['message']).to eq('Email already invited')
      expect(response).to have_http_status(:unprocessable_entity)
      expect(invite('inviter@demo.local')['message']).to eq('You cannot invite yourself')
      expect(invite('no-dot@demo')['message']).to eq('Please enter a valid email address')
      expect(invite('x@demo.local', name: ' ')['message']).to eq('Fill all fields')
      expect(invite('x@demo.local', role: 'owner')['message']).to eq('Select a role')
      expect(Omni::Invitation.count).to eq(1)
    end

    it 'invites a removed member again without touching the old membership' do
      membership = member!('came.back@demo.local', 'admin')
      membership.update!(removed_at: 1.day.ago)

      invite('came.back@demo.local', role: 'agent')

      expect(response).to have_http_status(:created)
      expect(membership.reload).to be_removed
    end

    it 'renews an expired invitation in place, and kills its old link' do
      old_token = invite_token('late@demo.local')
      invitation_for('late@demo.local').update_columns(expires_at: 1.minute.ago)

      new_token = invite_token('late@demo.local', role: 'supervisor')

      expect(Omni::Invitation.where(email: 'late@demo.local').pluck(:role)).to eq(['supervisor'])
      expect(Omni::Invitation.find_by_token(old_token)).to be_nil
      expect(Omni::Invitation.find_by_token(new_token)).to be_present
    end

    it 'says which settings are missing and invites nobody, while the rest works' do
      admin_headers
      ENV['OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET'] = nil
      ENV['FRONTEND_URL'] = nil

      body = invite('no.setup@demo.local')

      expect(response).to have_http_status(:service_unavailable)
      expect(body['message']).to include('OMNI_KEYCLOAK_ADMIN_CLIENT_SECRET, FRONTEND_URL')
      expect(Omni::Invitation.count).to eq(0)
      get '/api/omni/v1/me', headers: admin_headers
      expect(response).to have_http_status(:ok)
    end

    it 'allows a workspace 30 an hour, resends and deleted ones included', :links_for_many do
      ENV['OMNI_RATE_LIMIT_INVITATIONS'] = '2'
      invite('one@demo.local')
      delete "#{url}/#{invitation_for('one@demo.local').id}", headers: admin_headers
      invite('two@demo.local')
      expect(response).to have_http_status(:created)

      invite('three@demo.local')
      expect(response).to have_http_status(:too_many_requests)
      expect(Omni::Invitation.pluck(:email)).to eq(['two@demo.local'])

      other = Account.create!(name: 'Quota Other Demo')
      invite('three@demo.local', headers: member_headers('other.admin@demo.local', 'admin', account: other))
      expect(response).to have_http_status(:created)
    end
  end

  describe 'e-mail delivery', :smtp do
    it 'sends the link to the mailbox only' do
      body = invite('mail.person@demo.local')

      expect(body).to include('email_sent' => true)
      expect(body).not_to have_key('link')
      mail = ActionMailer::Base.deliveries.sole
      expect(mail.to).to eq(['mail.person@demo.local'])
      token = mail.body.encoded[%r{omni\.demo\.test/app/invitation#([\w-]+)}, 1]
      expect(Omni::Invitation.find_by_token(token)).to eq(invitation_for('mail.person@demo.local'))
    end

    it 'keeps the link out of the log, also at debug level' do
      admin_headers
      log = logged { invite('mail.log@demo.local') }

      token = ActionMailer::Base.deliveries.sole.body.encoded[/invitation#([\w-]+)/, 1]
      expect(token).to be_present
      expect(log).not_to include(token)
    end

    it 'tells the truth when the e-mail could not be sent, and never falls back to showing the link' do
      allow_any_instance_of(Mail::Message).to receive(:deliver).and_raise(Net::SMTPSyntaxError.new('501'))

      body = invite('mail.fails@demo.local')

      expect(response).to have_http_status(:created)
      expect(body['email_sent']).to be(false)
      expect(body).not_to have_key('link')
      expect(invitation_for('mail.fails@demo.local').status).to eq('pending')
    end
  end

  describe 'POST /invitations/:id/resend' do
    it 'replaces the link for another 24 hours, in the name of who sent it, and drops an earlier claim' do
      old_token = invite_token('again@demo.local')
      invitation = invitation_for('again@demo.local')
      invitation.update_columns(last_sent_at: 2.minutes.ago, expires_at: 1.hour.ago, claimed_user_id: invitation.inviter_user_id)
      second_admin = member_headers('second.admin@demo.local', 'admin')

      resend(invitation, headers: second_admin)

      expect(response).to have_http_status(:ok)
      new_token = response.parsed_body['link'].split('#').last
      expect(Omni::Invitation.find_by_token(old_token)).to be_nil
      expect(Omni::Invitation.find_by_token(new_token)).to eq(invitation)
      expect(invitation.reload).to have_attributes(claimed_user_id: nil, inviter: User.find_by!(email: 'second.admin@demo.local'))
      expect(invitation.expires_at).to be_within(1.minute).of(24.hours.from_now)
    end

    it 'refuses within a minute, and after an answer' do
      invite('fast@demo.local')
      invitation = invitation_for('fast@demo.local')
      resend(invitation)
      expect(response).to have_http_status(:too_many_requests)

      invitation.update_columns(last_sent_at: 1.hour.ago, state: 'accepted')
      resend(invitation)
      expect(response.parsed_body['error']).to eq('not_pending')
    end
  end

  it 'edits name and role while pending only, and writes it down' do
    invite('edit@demo.local')
    invitation = invitation_for('edit@demo.local')

    patch "#{url}/#{invitation.id}", params: { name: 'New Name', role: 'admin', email: 'x@demo.local' }, headers: admin_headers, as: :json
    expect(response.parsed_body['invitation']).to include('name' => 'New Name', 'role' => 'admin', 'email' => 'edit@demo.local')
    expect(Omni::AuditLog.find_by!(action: 'invitation.updated').metadata).to include('old_role' => 'agent', 'role' => 'admin')

    patch "#{url}/#{invitation.id}", params: { role: 'owner' }, headers: admin_headers, as: :json
    expect(response.parsed_body['error']).to eq('invalid_role')
    invitation.update_columns(state: 'rejected')
    patch "#{url}/#{invitation.id}", params: { role: 'agent' }, headers: admin_headers, as: :json
    expect(response.parsed_body['error']).to eq('not_pending')
  end

  it 'deletes a waiting or rejected invitation, which ends its link, but not an accepted one' do
    token = invite_token('gone@demo.local')
    invitation = invitation_for('gone@demo.local')

    invitation.update_columns(state: 'accepted')
    delete "#{url}/#{invitation.id}", headers: admin_headers
    expect(response).to have_http_status(:unprocessable_entity)

    invitation.update_columns(state: 'pending')
    delete "#{url}/#{invitation.id}", headers: admin_headers
    expect(response).to have_http_status(:no_content)
    expect(Omni::Invitation.find_by_token(token)).to be_nil
    expect(Omni::AuditLog.where(account_id: workspace.id).pluck(:action)).to include('invitation.created', 'invitation.deleted')
  end

  it 'keeps one workspace away from the invitations of another', :links_for_many do
    other = Account.create!(name: 'Northstar Invite Demo')
    other_admin = member_headers('north.admin@demo.local', 'admin', account: other)
    invite('private@demo.local')
    invitation = invitation_for('private@demo.local')
    invitation.update_columns(last_sent_at: 1.hour.ago)

    get url, headers: other_admin
    expect(response.parsed_body['invitations']).to eq([])
    resend(invitation, headers: other_admin)
    expect(response).to have_http_status(:not_found)
    patch "#{url}/#{invitation.id}", params: { role: 'admin' }, headers: other_admin, as: :json
    expect(response).to have_http_status(:not_found)
    delete "#{url}/#{invitation.id}", headers: other_admin
    expect(response).to have_http_status(:not_found)
    expect(invitation.reload.role).to eq('agent')
  end

  it 'refuses an Admin who lost the role while the request was waiting for the lock' do
    admin_headers
    admin = User.find_by!(email: 'inviter@demo.local')
    actions = Omni::InvitationActions.new(account: workspace, actor: admin)
    Omni::WorkspaceMembership.where(user_id: admin.id).update_all(role: 'supervisor')

    expect { actions.create!(email: 'late.admin@demo.local', name: 'Late', role: 'admin') }
      .to raise_error(Omni::InvitationError) { |e| expect(e.code).to eq(:forbidden) }
    expect(Omni::Invitation.count).to eq(0)
  end

  it 'lists newest first, 25 to a page, filtered by name, e-mail and role, with the expired ones marked' do
    admin_headers
    rows = Array.new(27) do |i|
      { account_id: workspace.id, email: "list#{i}@demo.local", full_name: "List #{i}", role: i.zero? ? 'admin' : 'agent', delivery: 'link',
        token_digest: "digest-#{i}", expires_at: i == 26 ? 1.hour.ago : 1.hour.from_now, last_sent_at: Time.current,
        created_at: i.minutes.from_now, updated_at: Time.current }
    end
    Omni::Invitation.insert_all!(rows)

    get url, headers: admin_headers
    expect(response.parsed_body['invitations'].size).to eq(25)
    expect(response.parsed_body['invitations'].first).to include('email' => 'list26@demo.local', 'status' => 'expired')
    expect(response.parsed_body['meta']).to eq('total' => 27, 'page' => 1, 'per_page' => 25)

    get url, params: { page: 2 }, headers: admin_headers
    expect(response.parsed_body['invitations'].size).to eq(2)
    get url, params: { role: 'admin' }, headers: admin_headers
    expect(response.parsed_body['invitations'].pluck('email')).to eq(['list0@demo.local'])
    get url, params: { q: 'LIST13' }, headers: admin_headers
    expect(response.parsed_body['invitations'].pluck('email')).to eq(['list13@demo.local'])
  end
end
