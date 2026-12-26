# frozen_string_literal: true

require_relative '../../../../omni_invitation_helper'

RSpec.describe 'Omni API v1 — the public invitation link (Phase 11 S2)', type: :request do
  include_context 'with invitations'

  let(:email) { 'guest@demo.local' }
  let(:password) { 'My-Own-Pass-2026' }

  def look(token)
    post '/api/omni/v1/invitation-links/look', params: { token: token }, as: :json
    response.parsed_body
  end

  def open_link(token, password: self.password)
    post '/api/omni/v1/invitation-links/open', params: { token: token, password: password }, as: :json
    response.parsed_body
  end

  def created_with(verified:)
    a_request(:post, keycloak_users_url).with do |request|
      body = JSON.parse(request.body)
      body['emailVerified'] == verified && body['email'] == email && body['enabled'] == true && body['firstName'] == 'Invited' &&
        body['lastName'] == 'Demo' && body['credentials'] == [{ 'type' => 'password', 'value' => password, 'temporary' => false }]
    end
  end

  it 'creates the account with the password the person chose, not verified because the Admin saw the link too' do
    token = invite_token(email)
    stub_keycloak_create(email, id: 'kc-new')
    expect(look(token)).to eq('account' => false)

    expect(open_link(token)).to eq('email' => email)

    expect(response.headers['Cache-Control']).to include('no-store')
    expect(created_with(verified: false)).to have_been_made.once
    expect(invitation_for(email).keycloak_user_id).to eq('kc-new')
    expect(User.where(email: email)).not_to exist
  end

  it 'marks the e-mail verified when the link went to the mailbox', :smtp do
    invite(email)
    token = ActionMailer::Base.deliveries.sole.body.encoded[/invitation#([\w-]+)/, 1]
    stub_keycloak_create(email)

    open_link(token)

    expect(created_with(verified: true)).to have_been_made.once
  end

  it 'keeps the password and the token out of the log, the audit log and the database' do
    token = invite_token(email)
    stub_keycloak_create(email)

    log = logged { open_link(token) }

    expect(response).to have_http_status(:ok)
    expect(log).to include('invitation-links/open')
    [log, Omni::AuditLog.all.map { |a| a.attributes.to_json }.join, invitation_for(email).attributes.to_json].each do |text|
      expect(text).not_to include(password)
      expect(text).not_to include(token)
    end
    filtered = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
                                             .filter('password' => password, 'token' => token)
    expect(filtered.values.uniq).to eq(['[FILTERED]'])
  end

  # Its Admin reads the workspace's audit log, and the missing row would show who had an account before.
  it 'writes the new account down without showing it to the workspace' do
    token = invite_token(email)
    stub_keycloak_create(email)
    open_link(token)

    row = Omni::AuditLog.find_by!(action: 'invitation.account_created')
    expect(row.account_id).to be_nil
    expect(row.ip_address.to_s).to be_present
    get '/api/omni/v1/audit-logs', headers: admin_headers
    expect(response.body).not_to include('account_created')
  end

  it 'never touches an account that exists' do
    token = invite_token(email)
    stub_keycloak_account(email)
    expect(look(token)).to eq('account' => true)

    open_link(token)

    expect(response).to have_http_status(:conflict)
    expect(response.parsed_body['error']).to eq('account_exists')
    expect(a_request(:post, keycloak_users_url)).not_to have_been_made
  end

  it 'works once: a second person with the link cannot set another password' do
    token = invite_token(email)
    stub_keycloak_create(email)
    open_link(token)
    stub_keycloak_account(email, verified: false)

    open_link(token, password: 'Someone-Elses-1')

    expect(response).to have_http_status(:conflict)
    expect(a_request(:post, keycloak_users_url)).to have_been_made.once
  end

  it 'treats a lost race for the account as an account that exists' do
    token = invite_token(email)
    stub_no_keycloak_account(email)
    stub_request(:post, keycloak_users_url).to_return(status: 409, body: { errorMessage: 'User exists with same username' }.to_json)

    open_link(token)

    expect(response).to have_http_status(:conflict)
  end

  it 'lets an unused account from an earlier link sign in, so a lost answer or a second invitation locks nobody out' do
    token = invite_token(email)
    stub_keycloak_account(email, verified: false, id: 'kc-earlier')

    look(token)

    expect(invitation_for(email).keycloak_user_id).to eq('kc-earlier')
    get '/api/omni/v1/me', headers: person_headers(email, sub: 'kc-earlier', 'email_verified' => false)
    expect(response).to have_http_status(:ok)
  end

  it 'refuses a short password, and says when the realm refuses one' do
    token = invite_token(email)
    [nil, 'short', 'x' * 129, ['array-of-pass']].each do |bad|
      open_link(token, password: bad)
      expect(response.parsed_body['error']).to eq('password_rejected')
    end
    expect(a_request(:any, /keycloak\.test/)).not_to have_been_made

    stub_no_keycloak_account(email)
    stub_request(:post, keycloak_users_url).to_return(status: 400, body: { errorMessage: 'Password policy not met' }.to_json)
    open_link(token)
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body).to eq('error' => 'password_rejected', 'message' => 'Password policy not met')
    expect(invitation_for(email).keycloak_user_id).to be_nil
  end

  it 'answers 503 and changes nothing when Keycloak is down or not set up' do
    token = invite_token(email)
    broken = [
      -> { stub_request(:get, /#{Regexp.escape(keycloak_users_url)}/).to_timeout },
      -> { stub_request(:get, /#{Regexp.escape(keycloak_users_url)}/).to_return(status: 403) },
      -> { stub_request(:get, /#{Regexp.escape(keycloak_users_url)}/).to_return(status: 200, body: '<html>') },
      -> { ENV['OMNI_KEYCLOAK_ADMIN_URL'] = nil }
    ]
    broken.each do |break_it|
      break_it.call
      open_link(token)
      expect(response).to have_http_status(:service_unavailable)
    end
    expect(invitation_for(email)).to have_attributes(state: 'pending', keycloak_user_id: nil)
  end

  it 'gives one answer for unknown, replaced, answered, deleted, expired and orphaned links' do
    dead = %w[made-up]
    dead << invite_token(email)
    invitation = invitation_for(email)
    invitation.update_columns(last_sent_at: 1.hour.ago)
    post "/api/omni/v1/invitations/#{invitation.id}/resend", headers: admin_headers, as: :json
    replaced_by = response.parsed_body['link'].split('#').last
    states = [
      { state: 'accepted' }, { state: 'rejected' }, { state: 'pending', expires_at: 1.minute.ago },
      { expires_at: 1.hour.from_now, inviter_user_id: nil }
    ]

    answers = []
    ask = lambda do |token|
      look(token)
      answers << [response.status, response.body]
      open_link(token)
      answers << [response.status, response.body]
    end
    dead.each(&ask)
    states.each do |attributes|
      invitation.update_columns(attributes)
      ask.call(replaced_by)
    end
    invitation.destroy!
    ask.call(replaced_by)

    expect(answers.uniq).to eq([[410, { error: 'invitation_expired', message: 'This link has expired' }.to_json]])
  end

  it 'makes no account over a copied link for someone who is already a member elsewhere', :links_for_many do
    member!(email, 'admin', account: Account.create!(name: 'Northstar Invite Demo'))
    token = invite_token(email)
    stub_keycloak_create(email)

    look(token)
    expect(response).to have_http_status(:gone)
    open_link(token)
    expect(response).to have_http_status(:gone)
    expect(a_request(:post, keycloak_users_url)).not_to have_been_made
  end

  # The Admin can open a copied link in the person's name. It must buy them nothing.
  it 'gives an Admin who opens their own link no more than a second seat in their own workspace', :links_for_many do
    northstar = Account.create!(name: 'Northstar Invite Demo')
    invite(email, role: 'admin', headers: member_headers('north@demo.local', 'admin', account: northstar))
    token = invite_token(email, role: 'admin')
    stub_keycloak_create(email, id: 'kc-fake')
    open_link(token)
    fake = person_headers(email, sub: 'kc-fake', 'email_verified' => false)

    post '/api/omni/v1/me/invitations/claim', params: { token: token }, headers: fake, as: :json
    post "/api/omni/v1/me/invitations/#{invitation_for(email).id}/accept", headers: fake, as: :json
    expect(response).to have_http_status(:ok)

    get '/api/omni/v1/workspaces', headers: fake
    expect(response.parsed_body['workspaces'].pluck('id')).to eq([workspace.id])
    get '/api/omni/v1/me/invitations', headers: fake
    expect(response.parsed_body['invitations']).to eq([])
    get '/api/omni/v1/members', headers: fake.merge('X-Omni-Workspace-Id' => northstar.id.to_s)
    expect(response).to have_http_status(:forbidden)
  end

  describe 'rate limits' do
    around do |example|
      before = [Rack::Attack.enabled, Rack::Attack.cache.store]
      Rack::Attack.enabled = true
      Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
      example.run
    ensure
      Rack::Attack.enabled, Rack::Attack.cache.store = before
    end

    it 'stops guessing tokens from one address, look and open together' do
      ip = { 'REMOTE_ADDR' => '198.51.100.7' }
      statuses = Array.new(12) do |i|
        post "/api/omni/v1/invitation-links/#{i.even? ? 'look' : 'open'}", params: { token: "guess-#{i}" }, headers: ip, as: :json
        response.status
      end

      expect(statuses).to eq(([410] * 10) + [429, 429])
    end

    it 'stops one person from trying many tokens' do
      invite(email)
      headers = person_headers(email).merge('REMOTE_ADDR' => '198.51.100.8')
      statuses = Array.new(11) do |i|
        post '/api/omni/v1/me/invitations/claim', params: { token: "guess-#{i}" }, headers: headers, as: :json
        response.status
      end

      expect(statuses).to eq(([410] * 10) + [429])
    end
  end
end
