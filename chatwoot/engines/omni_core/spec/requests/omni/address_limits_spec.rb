# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A whole office, or all of Meta, can stand behind one address.
RSpec.describe 'Request limits per address and per sign-in', type: :request do
  around do |example|
    settings = { 'OMNI_RATE_LIMIT_TOKEN' => '3', 'OMNI_RATE_LIMIT_ADDRESS' => '12', 'OMNI_RATE_LIMIT_WEBHOOK_IP' => '14' }
    before = ENV.to_h.slice(*settings.keys)
    enabled = Rack::Attack.enabled
    store = Rack::Attack.cache.store
    ENV.update(settings)
    Rack::Attack.enabled = true
    Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
    travel_to(Time.utc(2026, 12, 15, 10, 0, 10)) { example.run }
  ensure
    settings.each_key { |name| ENV[name] = before[name] }
    Rack::Attack.enabled = enabled
    Rack::Attack.cache.store = store
  end

  def answer(token = nil, path: '/api/omni/v1/me', from: '203.0.113.9', **headers)
    headers['Authorization'] = "Bearer #{token}" if token
    get path, headers: headers, env: { 'REMOTE_ADDR' => from }
    response.status
  end

  # What a rule counts a request under; nil: not at all.
  def key(rule, path, headers = {})
    env = Rack::MockRequest.env_for(path, { 'REMOTE_ADDR' => '10.0.0.2', 'HTTP_X_FORWARDED_FOR' => '203.0.113.9' }.merge(headers))
    Rack::Attack.throttles.fetch(rule).block.call(Rack::Attack::Request.new(env))
  end

  it 'counts signed-in people of one office apart' do
    expect(Array.new(3) { |i| Array.new(3) { answer("person-#{i}") } }.flatten).not_to include(429)
    expect(answer('person-0')).to eq(429)
    expect(answer('person-3')).not_to eq(429)
  end

  it 'has a ceiling for made-up tokens from one address' do
    expect(Array.new(12) { |i| answer("made-up-#{i}") }).not_to include(429)
    expect(answer('made-up-13')).to eq(429)
    expect(answer('made-up-13', from: '203.0.113.10')).not_to eq(429)
  end

  it 'keeps the lower limit per address for calls without a sign-in' do
    expect(Rack::Attack.throttles.fetch('req/ip').limit).to eq(3000)
    expect(key('req/ip', '/api/omni/v1/me')).to eq('203.0.113.9')
    expect(key('req/ip', '/api/omni/v1/me', 'HTTP_AUTHORIZATION' => 'Basic abc')).to eq('203.0.113.9')
    expect(key('req/ip', '/api/omni/v1/me', 'HTTP_AUTHORIZATION' => 'Bearer abc')).to be_nil
    expect(key('omni/token', '/api/omni/v1/me')).to be_nil
  end

  it 'counts the webhooks of Meta and the stores only under their own limits' do
    %w[/webhooks/whatsapp /webhooks/whatsapp/+15550100 /webhooks/instagram /bot /api/omni/v1/webhooks/meta/comments
       /api/omni/v1/webhooks/stores/abc].each do |path|
      expect(key('req/ip', path)).to be_nil, path
      expect(key('omni/address', path)).to be_nil, path
      expect(key('omni/webhooks/ip', path)).to eq('203.0.113.9'), path
    end
    expect(key('omni/webhooks/ip', '/api/omni/v1/me')).to be_nil
    expect(key('req/ip', '/bottle')).to eq('203.0.113.9')
  end

  it 'has a ceiling for webhooks too' do
    expect(Array.new(14) { answer(path: '/webhooks/whatsapp') }).not_to include(429)
    expect(answer(path: '/webhooks/whatsapp')).to eq(429)
  end

  it 'does not let a Forwarded header choose the address that is counted' do
    forged = { 'HTTP_FORWARDED' => 'for=198.51.100.7' }
    %w[req/ip omni/address].each { |rule| expect(key(rule, '/api/omni/v1/me', forged)).to eq('203.0.113.9') }
  end

  # nginx sends the one address it sees, also for people inside the company's own network
  # (deploy/tests/nginx-paths.py): Rails would believe a list that such a person begins.
  it 'counts two people on a private network apart, and neither as this computer' do
    keys = %w[10.20.0.5 10.20.0.6].map { |address| key('req/ip', '/api/omni/v1/me', 'HTTP_X_FORWARDED_FOR' => address) }
    expect(keys).to eq(%w[10.20.0.5 10.20.0.6])

    call = ->(address) { answer("made-up-#{rand}", from: '172.18.0.4', 'X-Forwarded-For' => address) }
    expect(Array.new(12) { call.call('10.20.0.5') }).not_to include(429)
    expect(call.call('10.20.0.5')).to eq(429)
    expect(call.call('10.20.0.6')).not_to eq(429)
  end
end
