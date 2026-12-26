# frozen_string_literal: true

require_relative '../../../../omni_licence_helper'

RSpec.describe 'Omni API v1 — the licence of the installation', :smtp, type: :request do
  include_context 'with an installation owner'
  include_context 'with a licence key'

  let(:url) { '/api/omni/v1/installation/licence' }
  let!(:admin) { member_headers('boss@demo.local', 'admin') }

  def upload(text, headers = owner_headers)
    put url, params: { licence: text }, headers: headers, as: :json
    response.parsed_body
  end

  def create_company(**change)
    body = { name: 'Northstar Demo', timezone: 'Africa/Cairo', admin_name: 'First Demo', admin_email: 'first@demo.local' }
    post installation_url, params: body.merge(change), headers: owner_headers, as: :json
    response.parsed_body['error']
  end

  def create_channel(tag, headers = admin)
    post '/api/omni/v1/channels', params: { channel_kind: 'webchat', name: tag, tag: tag, website_url: 'https://one.demo.local' },
                                  headers: headers, as: :json
    response.parsed_body
  end

  # A licence that ended, with its grace time.
  def end_licence!(**)
    travel_to(80.days.ago) { licence!(ends_on: 40.days.from_now.to_date.iso8601, **) }
    expect(state).to eq('ended')
  end

  describe 'the owner’s card' do
    it 'shows the installation and what is used, before and after the upload' do
      get url, headers: owner_headers
      expect(response.parsed_body['licence'])
        .to include('installation_id' => installation.id, 'state' => 'none', 'customer' => nil, 'grace_ends_on' => nil,
                    'limits' => include('companies' => { 'used' => 1, 'limit' => nil }))

      ends = 60.days.from_now.to_date
      expect(upload(licence_text(companies: 2, users: 3, ends_on: ends.iso8601))['licence'])
        .to include('state' => 'active', 'customer' => 'Demo Customer', 'plan_name' => 'Standard', 'ends_on' => ends.iso8601,
                    'grace_ends_on' => (ends + 14).iso8601, 'clock_back' => false,
                    'limits' => { 'companies' => { 'used' => 1, 'limit' => 2 }, 'users' => { 'used' => 1, 'limit' => 3 },
                                  'channels' => { 'used' => 0, 'limit' => nil } })
      expect(Omni::AuditLog.where(action: 'installation.licence_uploaded', actor_user_id: owner.id).count).to eq(1)
    end

    it 'says why a file is refused' do
      expect(upload('nonsense')).to eq('error' => 'invalid', 'message' => 'The license file is not valid.')
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'is closed to an Admin' do
      expect(upload(licence_text, admin)['error']).to eq('forbidden')
      expect(state).to eq('none')
    end
  end

  describe 'the limits over all companies together' do
    it 'refuses a company, a seat and a channel too many, and nothing below them' do
      licence!(companies: 2, users: 2, channels: 1)
      expect(create_company).to be_nil
      expect(create_company(name: 'Harbour Demo')).to eq('companies_limit_reached')

      # One member, and the seat promised to the first Admin of the new company.
      expect(invite('one.more@demo.local', headers: admin))
        .to eq('error' => 'licence_seats_full', 'message' => 'The license of this installation has no seats left.')

      expect(create_channel('one')).to include('channel')
      expect(create_channel('two')).to include('code' => 'channels_limit_reached', 'message' => 'Channel Limit Reached')
      expect(Omni::ChannelConfig.count).to eq(1)
      expect(Inbox.count).to eq(1)
    end

    it 'makes no company whose first Admin would have no seat' do
      licence!(users: 1)
      expect(create_company).to eq('licence_seats_full')
      expect(Account.count).to eq(1)
    end

    it 'asks again when an invitation is accepted, and a removed user frees a seat' do
      invite('late@demo.local', headers: admin)
      other = member!('other@demo.local', 'agent')
      licence!(users: 2)
      late = person_headers('late@demo.local', 'email_verified' => true)
      accept = "/api/omni/v1/me/invitations/#{invitation_for('late@demo.local').id}/accept"
      post accept, headers: late
      expect(response.parsed_body['error']).to eq('licence_seats_full')

      delete "/api/omni/v1/members/#{other.user_id}", headers: admin
      expect(response).to have_http_status(:ok)
      post accept, headers: late
      expect(response).to have_http_status(:ok)
    end

    it 'does not count a closed company, and asks again before it is opened' do
      member!('there@demo.local', 'agent')
      other = Account.create!(name: 'Harbour Demo')
      member!('here@demo.local', 'agent', account: other)
      Omni::ChannelProvisioner.new(account: other).create!(kind: 'webchat', attrs: { name: 'One', tag: 'one' })
      used = -> { %i[companies users channels].map { |kind| Omni::InstallationLicence.used(kind) } }
      status = ->(to) { update_company(other, status: to)['error'] }

      licence!(companies: 2, users: 3, channels: 1)
      expect(used.call).to eq([2, 3, 1])
      status.call('suspended')
      expect(used.call).to eq([2, 3, 1])
      status.call('closed')
      expect(used.call).to eq([1, 2, 0])

      expect(create_channel('two')).to include('channel')
      expect(status.call('active')).to eq('channels_limit_reached')
      licence!(companies: 1)
      expect(status.call('suspended')).to eq('companies_limit_reached')
      licence!(users: 2)
      expect(status.call('active')).to eq('licence_seats_full')
      expect(other.reload.status).to eq('closed')
      licence!(companies: 2, users: 3, channels: 2)
      expect(status.call('suspended')).to be_nil
      # From suspended nothing is asked: it was counted all the time.
      licence!(companies: 1, users: 1, channels: 1)
      expect(status.call('active')).to be_nil
    end

    it 'keeps the smaller limit the owner gave a company' do
      licence!(channels: 10)
      Omni::License.create!(account_id: workspace.id, max_channels: 1)
      create_channel('one')
      expect(create_channel('two')['message']).to eq('Channels limit reached (1/1)')
    end
  end

  describe 'after its end and the grace time' do
    before { end_licence! }

    it 'refuses new companies, invitations, channels and campaigns, and says why' do
      words = 'Nothing new can be added: the license of this installation is no longer valid.'
      expect(create_company).to eq('licence_ended')
      closed = Account.create!(name: 'Closed Demo', status: :closed)
      expect(update_company(closed, status: 'active')['error']).to eq('licence_ended')
      expect(invite('new@demo.local', headers: admin)).to eq('error' => 'licence_ended', 'message' => words)
      expect(create_channel('one')).to include('code' => 'licence_ended', 'message' => words)
      post '/api/omni/v1/campaigns', params: { idempotency_key: 'k-1', name: 'Demo' }, headers: admin, as: :json
      expect(response.parsed_body).to include('code' => 'licence_ended', 'message' => words)
    end

    it 'signs nobody out, and leaves messages, exports, erases and removals alone' do
      config = create(:inbox, account: workspace, greeting_enabled: false)
      conversation = create(:conversation, account: workspace, inbox: config)
      expect(create(:message, account: workspace, inbox: config, conversation: conversation, message_type: :incoming)).to be_persisted
      agent = member!('agent@demo.local', 'agent')
      expect(Omni::LicenceFile).not_to receive(:read)

      get '/api/omni/v1/inbox/conversations', headers: admin
      expect(response).to have_http_status(:ok)
      get '/api/omni/v1/contacts/export', headers: admin
      expect(response).to have_http_status(:ok)
      get '/api/omni/v1/privacy-requests', headers: admin
      expect(response).to have_http_status(:ok)
      delete "/api/omni/v1/members/#{agent.user_id}", headers: admin
      expect(response).to have_http_status(:ok)
    end

    it 'gives a person known here without a membership none, and keeps the file out of the log' do
      known = create(:user, email: 'known@demo.local')
      AccountUser.create!(account: workspace, user: known, role: :agent)
      get '/api/omni/v1/me', headers: person_headers('known@demo.local', 'omni_roles' => %w[omni_agent])
      expect([response.status, response.parsed_body['workspaces']]).to eq([200, []])

      filter = ActiveSupport::ParameterFilter.new(Rails.application.config.filter_parameters)
      expect(filter.filter('licence' => 'FXL1.x')).to eq('licence' => '[FILTERED]')
    end

    it 'gives a stranger who signs in for the first time no seat, and keeps those who have one' do
      env = { 'OMNI_OIDC_JIT_PROVISION' => 'true', 'OMNI_DEFAULT_WORKSPACE_ID' => workspace.id.to_s }
      ENV.update(env)
      get '/api/omni/v1/me', headers: person_headers('jit@demo.local', 'omni_roles' => %w[omni_agent])
      expect(response).to have_http_status(:forbidden)
      expect(User.where(email: 'jit@demo.local')).to be_empty
      get '/api/omni/v1/me', headers: admin
      expect(response.parsed_body['workspaces'].size).to eq(1)
    end

    it 'takes a new licence, and everything can be added again' do
      expect(upload(licence_text)['licence']).to include('state' => 'active')
      expect(create_channel('one')).to include('channel')
    end
  end

  describe 'who is told' do
    def told(headers)
      get '/api/omni/v1/me', headers: headers
      response.parsed_body['licence']
    end

    it 'tells the owner before the end, an Admin only once nothing can be added, an agent never' do
      agent = member_headers('agent@demo.local', 'agent')
      expect([owner_headers, admin, agent].map { |headers| told(headers) }).to all(be_nil)

      ends = 5.days.from_now.to_date
      licence!(ends_on: ends.iso8601)
      expect(told(owner_headers)).to eq('state' => 'ending', 'ends_on' => ends.iso8601, 'grace_ends_on' => (ends + 14).iso8601)
      expect([told(admin), told(agent)]).to all(be_nil)

      Omni::Installation.current.update!(licence_seen_at: 40.days.from_now)
      expect(told(owner_headers)).to include('state' => 'ended')
      expect(told(admin)).to eq('state' => 'ended')
      expect(told(agent)).to be_nil
    end

    it 'lets everybody in when Redis hangs, the key cannot be read or the licence breaks' do
      licence!(ends_on: 5.days.from_now.to_date.iso8601)
      allow(Redis::Alfred).to receive(:get).and_call_original
      allow(Redis::Alfred).to receive(:get).with(/omni:licence:/).and_raise(ConnectionPool::TimeoutError)
      expect(told(owner_headers)).to include('state' => 'ending')

      allow_any_instance_of(Pathname).to receive(:read).and_raise(Errno::EACCES)
      expect(told(owner_headers)).to include('state' => 'grace')
      get url, headers: owner_headers
      expect(response.parsed_body['licence']).to include('problem' => 'invalid', 'installation_id' => installation.id)

      allow(Omni::InstallationLicence).to receive(:shared).and_raise(NoMethodError)
      expect(told(owner_headers)).to be_nil
      expect(response).to have_http_status(:ok)
    end
  end
end
