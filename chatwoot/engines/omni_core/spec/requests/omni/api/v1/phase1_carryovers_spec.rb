# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Phase 1 Carry-Overs — Rack::Attack (🟡 3), Webhook Size Cap (🟡 5), Arel Email (🟡 7)', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Carryover Demo') }
  let!(:webchat_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat',
      attrs: {
        name: 'Carryover Webchat',
        tag: 'carryover_web',
        widget_settings: { security: { allowed_domains: '', hmac_mandatory: false } }
      }
    )
  end

  describe '🟡 3 — Rack::Attack throttles on /api/omni/v1/widget/* and /api/omni/v1/webhooks/meta/*' do
    around do |example|
      prev_enabled = Rack::Attack.enabled
      prev_store = Rack::Attack.cache.store
      prev_sessions = ENV.fetch('OMNI_RATE_LIMIT_WIDGET_SESSIONS', nil)
      prev_messages = ENV.fetch('OMNI_RATE_LIMIT_WIDGET_MESSAGES', nil)
      prev_webhook = ENV.fetch('OMNI_RATE_LIMIT_META_WEBHOOK', nil)

      Rack::Attack.enabled = true
      Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
      ENV['OMNI_RATE_LIMIT_WIDGET_SESSIONS'] = '2'
      ENV['OMNI_RATE_LIMIT_WIDGET_MESSAGES'] = '2'
      ENV['OMNI_RATE_LIMIT_META_WEBHOOK'] = '2'
      travel_to(Time.utc(2026, 12, 15, 10, 0, 10)) { example.run }
    ensure
      Rack::Attack.enabled = prev_enabled
      Rack::Attack.cache.store = prev_store
      ENV['OMNI_RATE_LIMIT_WIDGET_SESSIONS'] = prev_sessions
      ENV['OMNI_RATE_LIMIT_WIDGET_MESSAGES'] = prev_messages
      ENV['OMNI_RATE_LIMIT_META_WEBHOOK'] = prev_webhook
    end

    it 'returns 429 Too Many Requests when widget session, widget messages, or Meta webhook limits are exceeded' do
      wt = webchat_cfg.inbox.channel.website_token
      remote_env = { 'REMOTE_ADDR' => '198.51.100.42' }

      # Widget sessions throttle (limit 2/min/IP)
      2.times do
        post "/api/omni/v1/widget/#{wt}/sessions", params: { name: 'Rate Test' }, env: remote_env
        expect(response).to have_http_status(:ok)
      end
      visitor_jwt = response.parsed_body['session_token']

      post "/api/omni/v1/widget/#{wt}/sessions", params: { name: 'Rate Test 3' }, env: remote_env
      expect(response).to have_http_status(:too_many_requests)
      expect(response.headers['Retry-After']).to be_present

      # Widget messages throttle (limit 2/min/visitor)
      msg_headers = { 'Authorization' => "Bearer #{visitor_jwt}" }
      2.times do
        get "/api/omni/v1/widget/#{wt}/messages", headers: msg_headers, env: remote_env
        expect(response).to have_http_status(:ok)
      end
      get "/api/omni/v1/widget/#{wt}/messages", headers: msg_headers, env: remote_env
      expect(response).to have_http_status(:too_many_requests)

      # Meta webhook throttle (limit 2/min/IP)
      2.times do
        post '/api/omni/v1/webhooks/meta/comments',
             params: '{}',
             headers: { 'CONTENT_TYPE' => 'application/json' },
             env: { 'REMOTE_ADDR' => '198.51.100.99' }
        expect(response).to have_http_status(:ok)
      end
      post '/api/omni/v1/webhooks/meta/comments',
           params: '{}',
           headers: { 'CONTENT_TYPE' => 'application/json' },
           env: { 'REMOTE_ADDR' => '198.51.100.99' }
      expect(response).to have_http_status(:too_many_requests)
    end
  end

  describe '🟡 5 — Meta webhook body size cap before JSON.parse' do
    around do |example|
      prev_max = ENV.fetch('OMNI_WEBHOOK_MAX_BODY_BYTES', nil)
      ENV['OMNI_WEBHOOK_MAX_BODY_BYTES'] = '256'
      example.run
    ensure
      ENV['OMNI_WEBHOOK_MAX_BODY_BYTES'] = prev_max
    end

    it 'rejects payloads exceeding max body size with 413 Payload Too Large before calling JSON.parse' do
      oversized = "{\"data\":\"#{'a' * 400}\"}"
      expect(JSON).not_to receive(:parse)

      post '/api/omni/v1/webhooks/meta/comments',
           params: oversized,
           headers: { 'CONTENT_TYPE' => 'application/json' }
      expect(response).to have_http_status(:payload_too_large)
      expect(response.body).to include('"error":"payload_too_large"')
    end
  end

  describe '🟡 7 — Arel case-insensitive email collision check for HMAC-verified contacts' do
    it 'falls back to unverified_email when an HMAC-verified visitor submits a case-different existing email' do
      Contact.create!(account: workspace, name: 'Existing Upper', email: 'MixedCase@Demo.Local')
      channel = webchat_cfg.inbox.channel
      valid_hash = OpenSSL::HMAC.hexdigest('SHA256', channel.hmac_token, 'hmac-user-7')

      post "/api/omni/v1/widget/#{channel.website_token}/sessions",
           params: {
             identifier: 'hmac-user-7',
             identifier_hash: valid_hash,
             name: 'HMAC Visitor',
             email: 'MIXEDCASE@DEMO.LOCAL'
           }
      expect(response).to have_http_status(:ok)
      created = Contact.find(response.parsed_body.dig('contact', 'id'))
      expect(created.email).to be_nil
      expect(created.additional_attributes['unverified_email']).to eq('mixedcase@demo.local')
    end
  end
end
