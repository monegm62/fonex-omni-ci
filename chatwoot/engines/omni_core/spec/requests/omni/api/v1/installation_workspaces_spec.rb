# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'
require 'rake'

RSpec.describe 'Omni API v1 — the installation owner (Phase 11 S2)', type: :request do
  include_context 'with an installation owner'

  def create_company(headers: owner_headers, **overrides)
    body = { name: 'Northstar Owner Demo', timezone: 'Africa/Cairo', admin_name: 'First Demo', admin_email: 'first@demo.local' }
    post installation_url, params: body.merge(overrides), headers: headers, as: :json
    response.parsed_body
  end

  describe 'who may use it' do
    it 'answers 403 to every workspace role on every action' do
      Omni::WorkspaceMembership::ROLES.each do |role|
        headers = member_headers("#{role}@demo.local", role)
        [[:get, installation_url], [:post, installation_url], [:patch, "#{installation_url}/#{workspace.id}"],
         [:post, "#{installation_url}/#{workspace.id}/admin-invitations"], [:put, '/api/omni/v1/installation/maintenance']]
          .each do |verb, url|
            public_send(verb, url, headers: headers, as: :json)
            expect(response).to have_http_status(:forbidden), "#{role} #{verb} #{url}: #{response.status}"
          end
      end
      expect(Account.pluck(:name)).to eq([workspace.name])
    end

    # Every route of the engine, not a list: a new one is covered when it is added.
    it 'gives the owner nothing inside a workspace he is not a member of, on any route' do
      open_to_anyone = %w[health system-health me me/preferences me/invitations me/invitations/claim
                          me/invitations/1/accept me/invitations/1/reject auth/logout workspaces maintenance
                          csat-survey sales-orders webhooks/meta/comments webhooks/stores/1 help-images/1
                          business-info/logo]
      headers = owner_headers.merge('X-Omni-Workspace-Id' => workspace.id.to_s)
      routes = Omni::Engine.routes.routes.map { |r| [r.verb.downcase, r.path.spec.to_s.delete_suffix('(.:format)')] }
      checked = 0
      routes.each do |verb, path|
        next unless path.start_with?('/:v1/', '/v1/')

        route = path.split('/', 3).last
        next if route.start_with?('widget/', 'invitation-links/', 'installation/')

        url = route.gsub(/:\w+/, '1')
        next if open_to_anyone.include?(url)

        public_send(verb, "/api/omni/v1/#{url}", headers: headers)
        expect(response).to have_http_status(:forbidden), "#{verb} #{route}: HTTP #{response.status}"
        checked += 1
      end
      expect(checked).to be > 150

      get '/api/omni/v1/workspaces', headers: owner_headers
      expect(response.parsed_body['workspaces']).to eq([])
    end

    it 'says who the owner is at sign-in' do
      get '/api/omni/v1/me', headers: owner_headers
      expect(response.parsed_body).to include('installation_owner' => true, 'role' => nil, 'active_workspace' => nil)

      get '/api/omni/v1/me', headers: member_headers('agent@demo.local', 'agent')
      expect(response.parsed_body).to include('installation_owner' => false)
    end
  end

  describe 'creating a workspace', :smtp do
    it 'makes the workspace, its settings, the reasons and the Admin invitation, and nothing else' do
      owner_headers
      expect { create_company }.to change(Account, :count).by(1).and change(Omni::Invitation, :count).by(1)
                                                                .and change(Omni::WorkspaceMembership, :count).by(0)
      expect(response).to have_http_status(:created)

      account = Account.find_by!(name: 'Northstar Owner Demo')
      expect(Omni::WorkspaceSetting.find_by!(account_id: account.id))
        .to have_attributes(timezone: 'Africa/Cairo', default_locale: 'en', supported_locales: %w[en ar])
      expect(Omni::NotReadyReason.for_account(account.id).ordered.pluck(:name))
        .to eq(['Break', 'Lunch', 'Training', 'Follow Up', 'Technical Issue'])
      expect(Omni::Invitation.last).to have_attributes(account_id: account.id, role: 'admin', email: 'first@demo.local',
                                                       inviter_user_id: owner.id, delivery: 'email')
      expect(Omni::AuditLog.where(account_id: account.id).pluck(:action)).to contain_exactly('workspace.created', 'invitation.created')
      expect(response.parsed_body['workspace']).to include('status' => 'active', 'users_count' => 0, 'member' => false)
      expect(ActionMailer::Base.deliveries.size).to eq(1)
    end

    it 'keeps the workspace when the e-mail fails' do
      allow(Omni::InvitationMailer).to receive(:with).and_raise(Net::SMTPServerBusy.new('busy'))

      body = create_company

      expect(response).to have_http_status(:created)
      expect(body['email_sent']).to be(false)
      expect(Account.find_by(name: 'Northstar Owner Demo')).to be_present
    end

    it 'lets the invited Admin accept, although the owner is not a member' do
      create_company(admin_email: 'first@demo.local')
      link = ActionMailer::Base.deliveries.last.body.encoded[%r{/app/invitation#([\w-]{43})}, 1]
      stub_keycloak_account('first@demo.local')
      headers = person_headers('first@demo.local')

      post '/api/omni/v1/me/invitations/claim', params: { token: link }, headers: headers, as: :json
      expect(response).to have_http_status(:ok)
      post "/api/omni/v1/me/invitations/#{Omni::Invitation.last.id}/accept", headers: headers

      expect(response).to have_http_status(:ok)
      expect(Omni::WorkspaceMembership.last).to have_attributes(role: 'admin')
    end

    it 'makes the owner a member at once when he names himself' do
      create_company(admin_email: 'owner@demo.local', admin_name: 'Owner Demo')

      expect(response).to have_http_status(:created)
      account = Account.find_by!(name: 'Northstar Owner Demo')
      expect(Omni::WorkspaceMembership.find_by!(account_id: account.id, user_id: owner.id).role).to eq('admin')
      expect(AccountUser.find_by!(account_id: account.id, user_id: owner.id)).to be_administrator
      expect(Omni::Invitation.count).to eq(0)
    end

    it 'refuses a name in use, an empty field and a bad e-mail' do
      expect(create_company(name: workspace.name.upcase)['message'])
        .to eq('There is an existing business registered using the same name')
      expect(create_company(name: ' ')['message']).to eq('Fill all fields')
      expect(create_company(admin_email: 'nope@demo')['message']).to eq('Please enter a valid email address')
      expect(create_company(timezone: 'Mars/Olympus')['error']).to eq('invalid_timezone')
      expect(Account.count).to eq(1)
    end
  end

  describe 'without SMTP' do
    it 'refuses a second company whose Admin is someone else, and every copy link once there are two' do
      body = create_company

      expect(response).to have_http_status(:unprocessable_entity)
      expect(body['error']).to eq('smtp_required')
      expect(Account.count).to eq(1)

      admin = admin_headers
      invite('one.company@demo.local', headers: admin)
      expect(response).to have_http_status(:created)

      Account.create!(name: 'Second Demo')
      expect(invite('two.companies@demo.local', headers: admin)['error']).to eq('smtp_required')
      post "/api/omni/v1/invitations/#{Omni::Invitation.last.id}/resend", headers: admin, as: :json
      expect(response.parsed_body['error']).to eq('smtp_required')
    end
  end

  describe 'inviting an Admin again', :smtp do
    it 'renews a waiting one in a workspace without an Admin, and writes it in that workspace’s log' do
      2.times do
        post "#{installation_url}/#{workspace.id}/admin-invitations", params: { name: 'Rescue Demo', email: 'rescue@demo.local' },
                                                                      headers: owner_headers, as: :json
        Omni::Invitation.last.update_columns(last_sent_at: 2.minutes.ago)
      end

      expect(response).to have_http_status(:created)
      expect(Omni::Invitation.where(email: 'rescue@demo.local').count).to eq(1)
      expect(Omni::AuditLog.where(account_id: workspace.id, actor_user_id: owner.id).pluck(:action))
        .to eq(%w[invitation.created invitation.resent])

      post "#{installation_url}/#{workspace.id}/admin-invitations", params: { name: 'Me', email: 'owner@demo.local' },
                                                                    headers: owner_headers, as: :json
      expect(response.parsed_body['message']).to eq('You cannot invite yourself')
    end
  end

  describe 'the list' do
    it 'shows counts and dates only, and none of the company’s content or people' do
      member!('secret.admin@demo.local', 'admin', name: 'Secret Person')
      member!('secret.agent@demo.local', 'agent', name: 'Hidden Person')
      inbox = create(:inbox, account: workspace)
      contact = create(:contact, account: workspace, name: 'Secret Customer')
      conversation = create(:conversation, account: workspace, inbox: inbox, contact: contact)
      create(:message, account: workspace, inbox: inbox, conversation: conversation, content: 'secret words')
      create(:conversation, account: workspace, inbox: inbox, created_at: 40.days.ago)

      Omni::CompanyUsageRollupJob.perform_now
      Omni::CompanyUsageRollupJob.perform_now
      get installation_url, headers: owner_headers

      item = response.parsed_body['workspaces'].first
      expect(item).to include('name' => workspace.name, 'status' => 'active', 'users_count' => 2, 'admins_count' => 1,
                              'channels_count' => 0, 'conversations_30d' => 1, 'admin_invitation' => nil)
      expect(item['last_activity_at']).to be_present
      expect(response.body).not_to include('secret', 'Secret', 'Hidden')
    end

    it 'searches by name and ID' do
      Account.create!(name: 'Other Demo')

      get installation_url, params: { q: 'other' }, headers: owner_headers
      expect(response.parsed_body['workspaces'].pluck('name')).to eq(['Other Demo'])
      get installation_url, params: { q: workspace.id.to_s }, headers: owner_headers
      expect(response.parsed_body['workspaces'].pluck('id')).to include(workspace.id)
    end

    it 'asks the same number of queries for many companies and counts nothing when the page opens' do
      statements = lambda do
        seen = []
        record = ->(*, payload) { seen << payload[:sql] unless %w[SCHEMA TRANSACTION CACHE].include?(payload[:name]) }
        ActiveSupport::Notifications.subscribed(record, 'sql.active_record') { get installation_url, headers: owner_headers }
        seen
      end
      statements.call
      few = statements.call.size
      30.times { |i| Account.create!(name: "Company #{i} Demo") }
      many = statements.call

      expect(many.size).to eq(few)
      expect(many.grep(/COUNT\(.*\b(conversations|messages)\b|ai_runs/i)).to eq([])
    end

    it 'shows one page at a time, never more than 100' do
      2.times { |i| Account.create!(name: "Company #{i} Demo") }

      get installation_url, params: { per_page: 2, page: 2 }, headers: owner_headers
      expect(response.parsed_body).to include('total' => 3, 'page' => 2, 'per_page' => 2)
      expect(response.parsed_body['workspaces'].pluck('name')).to eq(['Company 1 Demo'])

      get installation_url, params: { per_page: 5000 }, headers: owner_headers
      expect(response.parsed_body['per_page']).to eq(100)
    end
  end

  describe 'renaming and limits' do
    around { |example| with_modified_env(OMNI_SERVICE_TOKEN_SECRET: SecureRandom.base64(33)) { example.run } }

    it 'renames, and refuses a name in use' do
      other = Account.create!(name: 'Taken Demo')

      update_company(workspace, name: 'Renamed Demo')
      expect(workspace.reload.name).to eq('Renamed Demo')
      expect(Omni::AuditLog.where(account_id: workspace.id).last.action).to eq('workspace.renamed')

      expect(update_company(other, name: 'renamed demo')['error']).to eq('name_taken')
    end

    it 'sets and clears the limits, and tells omni-ai the cost limit first' do
      stub_request(:put, %r{/v1/runtime/cost-limit\z}).to_return(status: 204)

      body = update_company(workspace, max_users: 2, max_channels: 1, max_ai_cost_cents: 500, ends_on: '2027-01-31')

      expect(body.dig('workspace', 'limits')).to eq('max_users' => 2, 'max_channels' => 1, 'max_ai_cost_cents' => 500,
                                                    'ends_on' => '2027-01-31')
      expect(a_request(:put, %r{/v1/runtime/cost-limit\z}).with(body: { monthly_cost_cap_cents: 500 }.to_json)).to have_been_made
      expect(Omni::License.find_by!(account_id: workspace.id).resolved_channel_limits['webchat']).to eq(4)

      cleared = update_company(workspace, max_users: nil, max_channels: '', max_ai_cost_cents: nil, ends_on: nil)
      expect(cleared.dig('workspace', 'limits').values).to all(be_nil)
      expect(Omni::License.find_by!(account_id: workspace.id))
        .to have_attributes(max_users: nil, max_channels: nil, max_ai_cost_cents: nil, expires_at: nil)
    end

    it 'saves nothing when omni-ai cannot take the cost limit' do
      stub_request(:put, %r{/v1/runtime/cost-limit\z}).to_return(status: 500)

      body = update_company(workspace, max_users: 2, max_ai_cost_cents: 500)

      expect(response).to have_http_status(:service_unavailable)
      expect(body['error']).to eq('ai_unavailable')
      expect(Omni::License.find_by(account_id: workspace.id)).to be_nil
    end

    it 'refuses a limit that is not a positive whole number' do
      expect(update_company(workspace, max_users: 'many')['error']).to eq('invalid_limit')
      expect(update_company(workspace, max_users: 0)['error']).to eq('invalid_limit')
      expect(update_company(workspace, ends_on: 'soon')['error']).to eq('invalid_date')
    end

    it 'refuses a new invitation and an acceptance over the user limit' do
      admin = admin_headers
      token = invite_token('second.person@demo.local', headers: admin)
      Omni::License.create!(account_id: workspace.id, max_users: 2)

      expect(invite('third.person@demo.local', headers: admin)['message']).to eq('Users seats Limit Reached')

      member!('filler@demo.local', 'agent')
      headers = person_headers('second.person@demo.local')
      post '/api/omni/v1/me/invitations/claim', params: { token: token }, headers: headers, as: :json
      post "/api/omni/v1/me/invitations/#{invitation_for('second.person@demo.local').id}/accept", headers: headers

      expect(response.parsed_body['error']).to eq('seats_limit_reached')
      expect(invitation_for('second.person@demo.local').state).to eq('pending')
    end

    it 'refuses a channel over the channel limit' do
      Omni::License.create!(account_id: workspace.id, max_channels: 1)
      provisioner = Omni::ChannelProvisioner.new(account: workspace)
      provisioner.create!(kind: 'webchat', attrs: { name: 'One', tag: 'one', website_url: 'https://one.demo.local' })

      expect { provisioner.create!(kind: 'webchat', attrs: { name: 'Two', tag: 'two', website_url: 'https://two.demo.local' }) }
        .to raise_error(Omni::ChannelProvisioner::LimitExceededError, /Channels limit reached/)
    end

    it 'warns the Admins, and only them, from 14 days before the end, without suspending anything' do
      admin = admin_headers
      agent = member_headers('agent@demo.local', 'agent')
      license = Omni::License.create!(account_id: workspace.id, expires_at: 20.days.from_now)
      get '/api/omni/v1/me', headers: admin
      expect(response.parsed_body['subscription']).to be_nil

      [14, 7, 1, -1].each do |days|
        license.update!(expires_at: days.days.from_now.in_time_zone('Africa/Cairo').end_of_day)
        get '/api/omni/v1/me', headers: admin
        expect(response.parsed_body.dig('subscription', 'days_left')).to eq(days), "#{days} days"
        get '/api/omni/v1/me', headers: agent
        expect(response.parsed_body['subscription']).to be_nil
      end
      expect(workspace.reload).to be_active
    end
  end

  describe 'the support center' do
    def put_support(url, headers = owner_headers)
      put '/api/omni/v1/installation/support', params: { support_url: url }, headers: headers, as: :json
    end

    def shown
      get '/api/omni/v1/me', headers: member_headers("p#{SecureRandom.hex(3)}@demo.local", 'agent')
      response.parsed_body['support_url']
    end

    it 'is set by the owner, shown to every signed-in person, and gone when emptied' do
      expect(shown).to be_nil
      put_support(' https://help.example.com/ar ')
      expect(response).to have_http_status(:ok)
      expect(shown).to eq('https://help.example.com/ar')
      expect(Omni::AuditLog.where(action: 'installation.support_updated').count).to eq(1)
      put_support('')
      expect(shown).to be_nil
    end

    it 'takes web addresses only, and only from the owner' do
      ['javascript:alert(1)', 'help.example.com', 'https://user:pw@example.com', "https://example.com/#{'a' * 500}"].each do |url|
        put_support(url)
        expect(response).to have_http_status(:unprocessable_entity), url
      end
      put_support('https://help.example.com', member_headers('boss@demo.local', 'admin'))
      expect(response).to have_http_status(:forbidden)
      expect(shown).to be_nil
    end
  end

  describe 'the maintenance notice' do
    def put_maintenance(body)
      put '/api/omni/v1/installation/maintenance', params: body, headers: owner_headers, as: :json
    end

    it 'is shown to any signed-in person before and during it, locks nobody out and goes when over' do
      from = 1.hour.from_now.change(usec: 0)
      put_maintenance(starts_at: from.iso8601, ends_at: (from + 1.hour).iso8601, message: 'Database update')
      expect(response).to have_http_status(:ok)

      agent = member_headers('agent@demo.local', 'agent')
      get '/api/omni/v1/maintenance', headers: agent
      expect(response.parsed_body['maintenance']).to include('message' => 'Database update', 'starts_at' => from.iso8601)

      travel_to(from + 30.minutes) do
        get '/api/omni/v1/me', headers: member_headers('late@demo.local', 'agent')
        expect(response).to have_http_status(:ok)
        expect(response.parsed_body['maintenance']).to be_present
      end
      travel_to(from + 2.hours) do
        get '/api/omni/v1/maintenance', headers: member_headers('later@demo.local', 'agent')
        expect(response.parsed_body['maintenance']).to be_nil
      end
    end

    it 'is cleared by sending nothing, and refuses an end before the start' do
      put_maintenance(starts_at: 1.hour.from_now.iso8601, ends_at: 2.hours.from_now.iso8601, message: 'x')
      put_maintenance(starts_at: 2.hours.from_now.iso8601, ends_at: 1.hour.from_now.iso8601, message: 'x')
      expect(response.parsed_body['error']).to eq('invalid_date')

      put_maintenance({})
      expect(Omni::Installation.current.maintenance).to be_nil
      expect(Omni::AuditLog.where(action: 'installation.maintenance_updated', actor_user_id: owner.id).count).to eq(2)
    end
  end

  describe 'system health' do
    it 'gives the services to the owner only; an Admin keeps the channel health' do
      admin = admin_headers
      stub_request(:any, //).to_return(status: 200, body: '{}')
      Omni::HealthAggregator.reset_cache!

      get '/api/omni/v1/system-health', headers: admin
      expect(response.parsed_body).not_to include('services')
      get '/api/omni/v1/channels/health', headers: admin
      expect(response).to have_http_status(:ok)
      get '/api/omni/v1/system-health', headers: owner_headers
      expect(response.parsed_body['services']).to be_present
    end
  end

  describe 'rake omni:set_owner' do
    before do
      Omni::Installation.delete_all
      Rails.application.load_tasks unless Rake::Task.task_defined?('omni:set_owner')
    end

    def set_owner(email, replace: nil)
      with_env('EMAIL' => email, 'NAME' => 'New Owner', 'REPLACE' => replace) do
        Rake::Task['omni:set_owner'].reenable
        Rake::Task['omni:set_owner'].invoke
      end
    end

    def with_env(values)
      before = values.keys.index_with { |key| ENV.fetch(key, nil) }
      ENV.update(values)
      yield
    ensure
      ENV.update(before)
    end

    it 'makes the first owner with a temporary password, refuses a second, and replaces on request' do
      stub_keycloak_create('new.owner@demo.local')
      expect { set_owner('new.owner@demo.local') }.to output(/Temporary password/).to_stdout
      expect(Omni::Installation.current.owner.email).to eq('new.owner@demo.local')
      expect(a_request(:post, keycloak_users_url).with { |r| JSON.parse(r.body)['credentials'].first['temporary'] })
        .to have_been_made
      expect(Omni::AuditLog.where(action: 'installation.owner_set').count).to eq(1)

      stub_keycloak_account('other.owner@demo.local')
      expect { set_owner('other.owner@demo.local') }.to raise_error(SystemExit).and output(/REPLACE=1/).to_stderr
      expect { set_owner('other.owner@demo.local', replace: '1') }.to output(/other.owner/).to_stdout
      expect(Omni::Installation.current.owner.email).to eq('other.owner@demo.local')
      expect(Omni::Installation.count).to eq(1)
    end
  end
end
