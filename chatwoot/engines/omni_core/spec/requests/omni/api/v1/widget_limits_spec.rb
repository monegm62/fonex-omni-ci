# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Limits of the public web chat', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Limits') }
  let(:shop) { website_token('limits_shop') }
  let(:address) { { 'REMOTE_ADDR' => '198.51.100.42' } }

  around do |example|
    names = %w[SESSIONS RESUMES CONFIG MESSAGES ADDRESS_MESSAGES].map { |name| "OMNI_RATE_LIMIT_WIDGET_#{name}" }
    settings = names.index_with { |name| ENV.fetch(name, nil) }
    enabled = Rack::Attack.enabled
    store = Rack::Attack.cache.store
    names.each { |name| ENV.delete(name) }
    Rack::Attack.enabled = true
    Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
    travel_to(Time.utc(2026, 12, 15, 10, 0, 10)) { example.run }
  ensure
    Rack::Attack.enabled = enabled
    Rack::Attack.cache.store = store
    settings.each { |name, value| ENV[name] = value }
  end

  def website_token(tag)
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: tag, tag: tag, widget_settings: { security: { allowed_domains: '' } } }
    ).inbox.channel.website_token
  end

  def limit(name, number)
    ENV["OMNI_RATE_LIMIT_WIDGET_#{name}"] = number.to_s
  end

  def open_chat(visitor = nil, widget: shop)
    post "/api/omni/v1/widget/#{widget}/sessions", headers: bearer(visitor), env: address
    response.parsed_body['session_token']
  end

  def write(visitor, widget: shop)
    post "/api/omni/v1/widget/#{widget}/messages", params: { content: 'Hello' }, headers: bearer(visitor), env: address
    response.status
  end

  def bearer(token)
    token ? { 'Authorization' => "Bearer #{token}" } : {}
  end

  it 'lets many customers behind one address in' do
    limits = Rack::Attack.throttles.slice('omni/widget/sessions/ip', 'omni/widget/config/ip').transform_values { |t| t.limit.call(nil) }
    expect(limits).to eq('omni/widget/sessions/ip' => 120, 'omni/widget/config/ip' => 600)
  end

  it 'counts only new visitors against the address' do
    limit('SESSIONS', 3)
    visitors = Array.new(3) { open_chat }
    open_chat
    expect(response).to have_http_status(:too_many_requests)

    (visitors * 2).each do |visitor|
      open_chat(visitor)
      expect(response).to have_http_status(:ok)
    end
  end

  it 'counts a false visitor token as a new visitor' do
    limit('SESSIONS', 1)
    open_chat('made-up-1')
    expect(response).to have_http_status(:ok)
    open_chat('made-up-2')
    expect(response).to have_http_status(:too_many_requests)
  end

  it 'counts each web chat apart, however its address is written' do
    limit('SESSIONS', 1)
    limit('CONFIG', 1)
    other = website_token('limits_other')
    open_chat
    open_chat(widget: other)
    expect(response).to have_http_status(:ok)

    encoded = format('%%%02X', shop.ord) + shop[1..]
    open_chat(widget: encoded)
    expect(response).to have_http_status(:too_many_requests)
    post "/api/omni/v1/widget/#{shop}/sessions.json", env: address
    expect(response).to have_http_status(:too_many_requests)

    get "/api/omni/v1/widget/#{shop}/config", env: address
    expect(response).to have_http_status(:ok)
    get "/api/omni/v1/widget/#{encoded}/config.json", env: address
    expect(response).to have_http_status(:too_many_requests)
  end

  # Rails reads any ending as a format.
  ['.json', '.j-son', '.a+b', '.x~y', '.%6Ason', '.json%20', '.'].each do |ending|
    it "counts an address that ends in #{ending}" do
      limit('SESSIONS', 1)
      open_chat
      post "/api/omni/v1/widget/#{shop}/sessions#{ending}", env: address
      expect(response).to have_http_status(:too_many_requests)
    end

    it "counts ratings at an address that ends in #{ending}" do
      with_modified_env('OMNI_RATE_LIMIT_CSAT' => '1') do
        2.times { post "/api/omni/v1/widget/#{shop}/csat/7#{ending}", env: address }
      end
      expect(response).to have_http_status(:too_many_requests)
    end
  end

  it 'holds one visitor to one limit, also with a fresh token' do
    limit('MESSAGES', 2)
    visitor = open_chat
    travel_to(1.second.from_now)
    fresh = open_chat(visitor)
    expect(fresh).not_to eq(visitor)

    expect([write(visitor), write(fresh), write(fresh)]).to eq([201, 201, 429])
    expect(write(open_chat)).to eq(201)
  end

  it 'holds one visitor who opens the chat again and again' do
    limit('RESUMES', 2)
    visitor = open_chat
    2.times { open_chat(visitor) }
    expect(response).to have_http_status(:ok)
    open_chat(visitor)
    expect(response).to have_http_status(:too_many_requests)
  end

  it 'stops many visitors of one address together' do
    limit('ADDRESS_MESSAGES', 3)
    visitors = Array.new(4) { open_chat }
    expect(visitors.map { |visitor| write(visitor) }).to eq([201, 201, 201, 429])

    # Reading the answers goes on, and made-up visitors use up nothing.
    get "/api/omni/v1/widget/#{shop}/messages", headers: bearer(visitors.last), env: address
    expect(response).to have_http_status(:ok)
  end

  it 'does not let made-up visitors use up the messages of an address' do
    limit('ADDRESS_MESSAGES', 2)
    visitor = open_chat
    3.times { write('made-up') }
    expect(write(visitor)).to eq(201)
  end

  it 'lets the browser keep the settings for a minute, but never a refusal' do
    get "/api/omni/v1/widget/#{shop}/config", env: address
    expect(response.headers['Cache-Control']).to include('max-age=60').and include('private')
    expect(response.headers['Vary']).to include('Origin')

    Channel::WebWidget.find_by!(website_token: shop).update!(allowed_domains: 'shop.demo.local')
    get "/api/omni/v1/widget/#{shop}/config", headers: { 'Origin' => 'https://other.example' }, env: address
    expect(response).to have_http_status(:forbidden)
    expect(response.headers['Cache-Control'].to_s).not_to include('max-age=60')
  end
end
