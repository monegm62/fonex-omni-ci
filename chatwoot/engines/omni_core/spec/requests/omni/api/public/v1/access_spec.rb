# frozen_string_literal: true

require_relative '../../../../../public_api_helper'

RSpec.describe 'Public API — who gets in', :public_api, type: :request do
  let!(:workspace) { workspace_with_api('Acme Public API') }
  let(:key) { key_for(workspace, 'contacts:read') }

  # What a caller can see of an answer, without the parts that differ for every request.
  def visible
    changing = %w[X-Request-Id X-Runtime ETag X-RateLimit-Remaining]
    [response.status, response.body.gsub(/"request_id":"[^"]*"/, ''), response.headers.except(*changing)]
  end

  def count_queries(&)
    count = 0
    counter = ->(*, payload) { count += 1 unless payload[:name] == 'SCHEMA' || payload[:sql].match?(/SAVEPOINT|TRANSACTION/) }
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record', &)
    count
  end

  it 'lets a key in and keeps the answer out of caches' do
    call_api(:get, '/contacts', key: key)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('data' => [], 'next_cursor' => nil)
    expect(response.headers['Cache-Control']).to eq('no-store')
  end

  describe 'the switch' do
    it 'Off: answers like an address the product does not know, with or without a key' do
      key
      Omni::WorkspaceSetting.update_all(public_api_enabled: false)
      # As a server answers, without the developers' page.
      settings = Rails.application.env_config.merge('action_dispatch.show_detailed_exceptions' => false)
      allow(Rails.application).to receive(:env_config).and_return(settings)
      get '/api/omni/no/such/address'
      unknown = visible

      [[:get, '/contacts', key], [:get, '/contacts', nil], [:post, '/contacts', key], [:get, '/nothing', key]].each do |verb, path, used|
        call_api(verb, path, key: used, body: verb == :post ? { name: 'A' } : nil)
        expect(response.status).to eq(404), path
      end
      get '/api/omni/public/v1/contacts', headers: { 'Authorization' => "Bearer #{key}" }
      expect(visible).to eq(unknown)
    end

    it 'Off in one workspace while On in another: its key finds nothing' do
      off = workspace_with_api('Acme Off', enabled: false)
      call_api(:get, '/contacts', key: key_for(off, 'contacts:read'))
      expect(response).to have_http_status(:not_found)
      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:ok)
    end
  end

  describe 'a key that does not open' do
    it 'gives one answer, with the same work, for no key, a wrong, a revoked, an expired key and a foreign address' do
      revoked = key_for(workspace, 'contacts:read')
      Omni::ApiKey.last.update_columns(revoked_at: 1.minute.ago)
      expired = key_for(workspace, 'contacts:read')
      Omni::ApiKey.last.update_columns(expires_at: 1.second.ago)
      ranged = key_for(workspace, 'contacts:read', allowed_ranges: ['203.0.113.0/24'])
      almost = "#{key[0..-2]}#{key[-1] == 'a' ? 'b' : 'a'}"
      made_up = "omni_#{'a' * 10}_#{'b' * 43}"

      answers = [nil, 'nonsense', "omni_\xFF", made_up, almost, revoked, expired, ranged].map do |used|
        Redis::Alfred.with { |conn| conn.keys('omni:public_api:*').each { |name| conn.del(name) } }
        queries = count_queries { call_api(:get, '/contacts', key: used) }
        [visible, queries]
      end

      expect(answers.first.first.first).to eq(401)
      expect(answers.uniq.size).to eq(1)
      expect(response.headers['WWW-Authenticate']).to eq('Bearer')
      expect(response.body).not_to include('revoked', 'expired')
    end

    it 'always compares a whole hash, also when no key has the prefix' do
      allow(ActiveSupport::SecurityUtils).to receive(:secure_compare).and_call_original
      call_api(:get, '/contacts', key: "omni_#{'a' * 10}_#{'b' * 43}")
      expect(ActiveSupport::SecurityUtils).to have_received(:secure_compare).with(/\A\h{64}\z/, '0' * 64)
    end

    it 'counts a revocation from the next request' do
      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:ok)
      Omni::ApiKey.last.update_columns(revoked_at: Time.current)
      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:unauthorized)
    end

    it 'takes the key from the header only' do
      get "/api/omni/public/v1/contacts?api_key=#{key}"
      expect(response).to have_http_status(:unauthorized)
      call_api(:get, '/contacts', headers: { 'X-Omni-Api-Key' => key })
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe 'allowed addresses' do
    it 'opens from the listed ranges only' do
      ranged = key_for(workspace, 'contacts:read', allowed_ranges: ['203.0.113.0/28', '2001:db8::/32'])
      { '203.0.113.5' => 200, '::ffff:203.0.113.5' => 200, '2001:db8::7' => 200, '203.0.113.77' => 401, '2001:db9::1' => 401 }
        .each do |address, status|
          call_api(:get, '/contacts', key: ranged, address: address)
          expect(response.status).to eq(status), address
        end
    end

    it 'refuses a range that is not one, and one that takes everybody in' do
      ['not-an-address', '0.0.0.0/0', '::/0', '203.0.113.0/99'].each do |range|
        expect { key_for(workspace, 'contacts:read', allowed_ranges: [range]) }.to raise_error(ActiveRecord::RecordInvalid), range
      end
    end
  end

  describe 'limits' do
    around do |example|
      names = { 'KEY' => '3', 'ADDRESS' => '6', 'FAILED' => '2' }.transform_keys { |name| "OMNI_RATE_LIMIT_PUBLIC_API_#{name}" }
      before = names.keys.index_with { |name| ENV.fetch(name, nil) }
      names.each { |name, value| ENV[name] = value }
      travel_to(Time.utc(2027, 1, 7, 10, 0, 10)) { example.run }
    ensure
      before.each { |name, value| ENV[name] = value }
    end

    it 'counts each key on its own and says so in the headers' do
      other = key_for(workspace, 'contacts:read')
      left = Array.new(3) { call_api(:get, '/contacts', key: key).then { response.headers['X-RateLimit-Remaining'] } }
      expect(left).to eq(%w[2 1 0])
      expect(response.headers).to include('X-RateLimit-Limit' => '3', 'X-RateLimit-Reset' => Time.utc(2027, 1, 7, 10, 1).to_i.to_s)

      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:too_many_requests)
      expect(error_code).to eq('rate_limited')
      expect(response.headers['Retry-After']).to eq('50')
      call_api(:get, '/contacts', key: other, address: '198.51.100.8')
      expect(response).to have_http_status(:ok)
      travel 1.minute
      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:ok)
    end

    it 'limits one address over all its keys' do
      keys = [key, key_for(workspace, 'contacts:read'), key_for(workspace, 'contacts:read')].cycle
      statuses = Array.new(7) { call_api(:get, '/contacts', key: keys.next).then { response.status } }
      expect(statuses.first(6)).to all(eq(200))
      expect(statuses.last).to eq(429)
    end

    it 'has a stricter limit for failed keys, and a good key from the same address still works' do
      statuses = Array.new(3) { call_api(:get, '/contacts', key: 'wrong').then { response.status } }
      expect(statuses).to eq([401, 401, 429])
      call_api(:get, '/contacts', key: key)
      expect(response).to have_http_status(:ok)
    end
  end

  it 'writes the last use at most once a minute' do
    travel_to(Time.utc(2027, 1, 7, 10, 0, 0)) do
      call_api(:get, '/contacts', key: key, address: '203.0.113.9')
      stamped = Omni::ApiKey.last
      expect(stamped).to have_attributes(last_used_at: Time.current, last_used_ip: '203.0.113.9')
      travel 30.seconds
      call_api(:get, '/contacts', key: key, address: '203.0.113.10')
      expect(stamped.reload.last_used_ip).to eq('203.0.113.9')
      travel 31.seconds
      call_api(:get, '/contacts', key: key, address: '203.0.113.10')
      expect(stamped.reload.last_used_ip).to eq('203.0.113.10')
    end
  end

  it 'is not open to scripts of other sites' do
    call_api(:get, '/contacts', key: key, headers: { 'Origin' => 'https://shop.example.com' })
    expect(response.headers['Access-Control-Allow-Origin']).to be_nil
  end

  it 'keeps what callers send out of the request log' do
    log = StringIO.new
    logger = ActiveSupport::Logger.new(log)
    allow(Rails).to receive(:logger).and_return(logger)
    before = ActionController::Base.logger
    ActionController::Base.logger = ActionController::API.logger = logger
    writer = key_for(workspace, 'contacts:write')
    call_api(:post, '/contacts', key: writer, body: { name: 'Hidden Name', email: 'hidden@example.test' })
    expect(response).to have_http_status(:created)
    expect(log.string).to include('Omni::Api::Public::V1::ContactsController')
    expect(log.string).not_to match(/Hidden Name|hidden@example|#{writer.last(43)}/)
  ensure
    ActionController::Base.logger = ActionController::API.logger = before
  end
end
