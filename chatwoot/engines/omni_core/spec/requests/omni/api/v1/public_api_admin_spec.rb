# frozen_string_literal: true

require_relative '../../../../public_api_helper'

RSpec.describe 'Omni API v1 — the page "API and webhooks"', :public_api, type: :request do
  let!(:workspace) { Account.create!(name: 'Acme API Page') }
  let!(:admin) { headers_for('admin') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before { allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('93.184.216.34')]) }

  def headers_for(role)
    token = OmniJwtTestHelper.build_token('sub' => "sub-api-#{role}", 'email' => "api.#{role}@demo.local", 'name' => "#{role} Demo",
                                          'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}" }.tap { |headers| get '/api/omni/v1/me', headers: headers }
  end

  def admin_call(verb, path = '', body = nil)
    public_send(verb, "/api/omni/v1/public-api#{path}", params: body, headers: admin.dup, as: :json)
    response.parsed_body
  end

  def actions
    Omni::AuditLog.where(account_id: workspace.id).order(:id).pluck(:action) - ['member.invited']
  end

  it 'is Off at first; the switch is audited, and turning it Off drops what waits' do
    expect(admin_call(:get)).to include('enabled' => false, 'keys' => [], 'webhooks' => [])
    expect(admin_call(:put, '/settings', { enabled: true })['enabled']).to be(true)
    admin_call(:put, '/settings', { enabled: true })
    expect(actions).to eq(['workspace.public_api_updated'])

    admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/in', events: ['contact.created'] })
    allow(Omni::WebhookDeliveryJob).to receive(:wake)
    Contact.create!(account: workspace, name: 'Waiting')
    expect(Omni::WebhookDelivery.pending.count).to eq(1)
    perform_enqueued_jobs(only: Omni::WebhookAbandonJob) { admin_call(:put, '/settings', { enabled: false }) }
    expect(Omni::WebhookDelivery.sole).to have_attributes(status: 'failed', error: 'switched_off', payload_encrypted: nil)
  end

  describe 'keys' do
    it 'shows the full key once and stores its hash only' do
      made = admin_call(:post, '/keys', { name: 'Online store', permissions: %w[contacts:read], allowed_ranges: ['203.0.113.7'],
                                          expires_on: 10.days.from_now.to_date.iso8601 })
      expect(response).to have_http_status(:created)
      secret = made['secret']
      expect(secret).to match(Omni::ApiKey::FORMAT)
      expect(made['key']).to include('prefix' => secret.first(15), 'allowed_ranges' => ['203.0.113.7/32'], 'live' => true)
      stored = Omni::ApiKey.last
      expect(stored.attributes.to_json).not_to include(secret.last(43))
      expect(stored.key_digest).to eq(Digest::SHA256.hexdigest(secret))
      expect(admin_call(:get).to_json).not_to include(secret.last(43), stored.key_digest)
      expect(stored.expires_at.in_time_zone(Omni::WorkingHours.default_timezone).strftime('%F %T')).to end_with('23:59:59')
    end

    it 'allows 20 active keys; a revoked one makes room' do
      20.times { |i| admin_call(:post, '/keys', { name: "K#{i}", permissions: ['contacts:read'] }) }
      admin_call(:post, '/keys', { name: 'One more', permissions: ['contacts:read'] })
      expect([response.status, response.parsed_body['error']]).to eq([422, 'limit_reached'])
      admin_call(:delete, "/keys/#{Omni::ApiKey.first.id}")
      expect(response).to have_http_status(:no_content)
      admin_call(:post, '/keys', { name: 'One more', permissions: ['contacts:read'] })
      expect(response).to have_http_status(:created)
      expect(actions).to include('api_key.created', 'api_key.revoked')
    end

    it 'refuses a key without a name or permission, with an old date, or for another company' do
      other = Account.create!(name: 'Other Keys')
      [{ permissions: ['contacts:read'] }, { name: 'A' }, { name: 'A', permissions: ['contacts:read'], expires_on: '2020-01-01' },
       { name: 'A', permissions: ['contacts:read'], expires_on: 'soon' }].each do |body|
        admin_call(:post, '/keys', body)
        expect(response.status).to eq(422), body.inspect
      end
      admin_call(:post, '/keys', { name: 'A', permissions: ['contacts:read'], account_id: other.id })
      expect(Omni::ApiKey.sole.account_id).to eq(workspace.id)
      theirs = Omni::ApiKey.issue!(account: other, user: key_maker, name: 'T', permissions: ['contacts:read']).first
      admin_call(:delete, "/keys/#{theirs.id}")
      expect(response).to have_http_status(:not_found)
    end
  end

  describe 'webhooks' do
    it 'shows the signing secret once, and a new one after a rotation' do
      made = admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/in', events: %w[contact.created message.created] })
      expect(response).to have_http_status(:created)
      expect(made['secret']).to start_with('whsec_')
      webhook = Omni::WebhookEndpoint.last
      expect(webhook.secret_encrypted).not_to include(made['secret'])
      expect(admin_call(:get).to_json).not_to include('whsec_')
      rotated = admin_call(:post, "/webhooks/#{webhook.id}/rotate-secret")['secret']
      expect(rotated).not_to eq(made['secret'])
      expect(webhook.reload.signing_key).to eq(Base64.strict_decode64(rotated.delete_prefix('whsec_')))
    end

    it 'takes only public https addresses' do
      ['http://hooks.example.com/', 'https://user:pass@hooks.example.com/', 'https://hooks.example.com:22/', 'ftp://hooks.example.com/',
       'https://', 'javascript:alert(1)', 'https://hooks.example.com/#a', "https://hooks.example.com/\r\nX: 1"].each do |url|
        admin_call(:post, '/webhooks', { url: url, events: ['contact.created'] })
        expect(response.status).to eq(422), url
      end
      allow(SsrfFilter::DEFAULT_RESOLVER).to receive(:call).and_return([IPAddr.new('93.184.216.34'), IPAddr.new('192.168.0.9')])
      admin_call(:post, '/webhooks', { url: 'https://inside.example.com/', events: ['contact.created'] })
      expect(response.parsed_body['error']).to eq('address_not_public')
      expect(Omni::WebhookEndpoint.count).to eq(0)
    end

    it 'allows 10 webhooks, known events only, and nothing of another company' do
      other = Account.create!(name: 'Other Hooks')
      foreign = Omni::WebhookEndpoint.new(account: other, url: 'https://hooks.example.com/', events: ['contact.created'])
      foreign.new_secret
      foreign.save!
      { delete: '', patch: '', post: '/test', get: '/deliveries' }.each do |verb, path|
        admin_call(verb, "/webhooks/#{foreign.id}#{path}", { paused: true })
        expect(response.status).to be_in([404, 422]), "#{verb} #{path}"
      end
      expect(foreign.reload).to have_attributes(paused_at: nil, removed_at: nil)

      admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/', events: ['channel.secret'] })
      expect(response).to have_http_status(:unprocessable_entity)
      11.times { admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/', events: ['contact.created'] }) }
      expect(response.parsed_body['error']).to eq('limit_reached')
    end

    it 'pauses, starts again, tests and removes a webhook' do
      admin_call(:put, '/settings', { enabled: true })
      id = admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/in', events: ['contact.created'] }).dig('webhook', 'id')
      expect(admin_call(:patch, "/webhooks/#{id}", { paused: true })['webhook']).to include('paused' => true, 'pause_reason' => 'manual')
      expect(admin_call(:patch, "/webhooks/#{id}", { paused: false })['webhook']).to include('paused' => false, 'pause_reason' => nil)

      client = instance_double(Omni::WebhookClient, post: 200)
      allow(Omni::WebhookClient).to receive(:new).and_return(client)
      perform_enqueued_jobs(only: Omni::WebhookDeliveryJob) { admin_call(:post, "/webhooks/#{id}/test") }
      expect(response).to have_http_status(:accepted)
      expect(admin_call(:get, "/webhooks/#{id}/deliveries")['deliveries']).to contain_exactly(
        include('event' => 'test', 'status' => 'delivered', 'response_status' => 200, 'attempts' => 1)
      )
      # Review (5): one test at a time in the whole workspace, asked before anything is stored or read.
      other = admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/two', events: ['contact.created'] }).dig('webhook', 'id')
      seen = []
      ActiveSupport::Notifications.subscribed(->(*, payload) { seen << payload[:sql] }, 'sql.active_record') do
        admin_call(:post, "/webhooks/#{other}/test")
      end
      expect([response.status, response.parsed_body['error']]).to eq([422, 'test_running'])
      expect(seen.grep(/webhook_deliveries/)).to eq([])
      Redis::Alfred.with { |conn| conn.keys('omni:webhook:*').each { |key| conn.del(key) } }
      admin_call(:post, "/webhooks/#{other}/test")
      expect(response).to have_http_status(:accepted)
      admin_call(:delete, "/webhooks/#{id}")
      expect(admin_call(:get)['webhooks'].pluck('id')).to eq([other])
      expect(actions.uniq).to include('webhook.created', 'webhook.updated', 'webhook.tested', 'webhook.deleted')
    end
  end

  # Review (8): two Admins at the same moment.
  it 'counts the webhooks under a lock' do
    seen = []
    ActiveSupport::Notifications.subscribed(->(*, payload) { seen << payload[:sql] }, 'sql.active_record') do
      admin_call(:post, '/webhooks', { url: 'https://hooks.example.com/in', events: ['contact.created'] })
    end
    lock = seen.index { |sql| sql.include?('workspace_settings') && sql.include?('FOR UPDATE') }
    count = seen.index { |sql| sql.include?('COUNT') && sql.include?('webhook_endpoints') }
    expect([lock, count]).to all(be_present)
    expect(lock).to be < count
  end

  it 'gives the contract to signed-in Admins' do
    expect(admin_call(:get, '/openapi')).to include('openapi' => '3.1.0', 'paths' => include('/contacts'))
    get '/api/omni/v1/public-api/openapi'
    expect(response).to have_http_status(:unauthorized)
  end
end
