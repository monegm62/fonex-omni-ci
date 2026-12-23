# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Public Webchat Widget & Language Settings', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'admin', email: 'lang.admin@demo.local', sub: 'sub-lang-admin')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  describe 'Language Settings [24]' do
    it 'reads and updates workspace language settings with admin RBAC and audit logging' do
      admin_headers = auth_headers
      agent_headers = auth_headers(role: 'agent', email: 'lang.agent@demo.local', sub: 'sub-lang-agent')

      get '/api/omni/v1/language-settings', headers: agent_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('language_settings', 'supported_locales')).to eq(%w[en ar])

      patch '/api/omni/v1/language-settings',
            params: { supported_locales: %w[en ar], default_locale: 'ar', allow_user_language_choice: true },
            headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      patch '/api/omni/v1/language-settings',
            params: {
              supported_locales: %w[en ar fr],
              default_locale: 'ar',
              allow_user_language_choice: true,
              auto_reply_texts: { ar: { welcome: 'أهلاً بك في خدمة عملاء أكمي' } }
            },
            headers: admin_headers
      expect(response).to have_http_status(:ok)
      body = response.parsed_body['language_settings']
      expect(body['default_locale']).to eq('ar')
      expect(body['supported_locales']).to eq(%w[en ar fr])
      expect(body.dig('auto_reply_texts', 'ar', 'welcome')).to eq('أهلاً بك في خدمة عملاء أكمي')
      expect(Omni::AuditLog.where(action: 'workspace.language_settings_updated')).to exist
    end
  end

  describe 'Public Widget API — allowed_domains, HMAC verification, sessions & messages' do
    let!(:webchat_config) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat',
        attrs: {
          name: 'Acme Webchat',
          tag: 'acme_widget_public',
          website_url: 'https://shop.demo.local',
          widget_settings: {
            appearance: { primary_color: '#0C646E', header_title: 'Acme Online Support' },
            security: { allowed_domains: 'shop.demo.local', hmac_mandatory: true }
          }
        }
      )
    end

    let(:website_token) { webchat_config.inbox.channel.website_token }
    let(:hmac_token) { webchat_config.inbox.channel.hmac_token }

    it 'enforces allowed_domains, enforces HMAC identity, creates session, and exchanges messages' do
      # Disallowed origin -> 403
      get "/api/omni/v1/widget/#{website_token}/config", headers: { 'Origin' => 'https://untrusted.example' }
      expect(response).to have_http_status(:forbidden)

      # Allowed origin -> 200 with public config & languages
      origin_headers = { 'Origin' => 'https://shop.demo.local' }
      get "/api/omni/v1/widget/#{website_token}/config", headers: origin_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['channel_name']).to eq('Acme Webchat')
      expect(response.parsed_body['hmac_mandatory']).to be(true)

      # Session without valid HMAC -> 403
      post "/api/omni/v1/widget/#{website_token}/sessions",
           params: { identifier: 'visitor-1', identifier_hash: 'bad-hash', name: 'Mona Demo' },
           headers: origin_headers
      expect(response).to have_http_status(:forbidden)

      # Valid HMAC -> 200 + visitor session token & pubsub_token
      valid_hash = OpenSSL::HMAC.hexdigest('SHA256', hmac_token, 'visitor-1')
      post "/api/omni/v1/widget/#{website_token}/sessions",
           params: { identifier: 'visitor-1', identifier_hash: valid_hash, name: 'Mona Demo', locale: 'ar' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      session_token = response.parsed_body['session_token']
      expect(session_token).to be_present
      expect(response.parsed_body['pubsub_token']).to be_present

      # Missing visitor token -> 401
      get "/api/omni/v1/widget/#{website_token}/messages", headers: origin_headers
      expect(response).to have_http_status(:unauthorized)

      # Send & read messages with visitor token
      visitor_headers = origin_headers.merge('Authorization' => "Bearer #{session_token}")
      post "/api/omni/v1/widget/#{website_token}/messages",
           params: { content: 'مرحباً، أحتاج مساعدة في طلبي', locale: 'ar' },
           headers: visitor_headers
      expect(response).to have_http_status(:created)
      expect(response.parsed_body.dig('message', 'content')).to eq('مرحباً، أحتاج مساعدة في طلبي')

      get "/api/omni/v1/widget/#{website_token}/messages", headers: visitor_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['messages'].length).to eq(1)
    end

    it "adds no message of its own after a visitor's first message" do
      webchat_config.inbox.channel.update!(hmac_mandatory: false)
      headers = { 'Origin' => 'https://shop.demo.local' }
      post "/api/omni/v1/widget/#{website_token}/sessions", params: { name: 'Mona Demo' }, headers: headers
      headers['Authorization'] = "Bearer #{response.parsed_body['session_token']}"

      post "/api/omni/v1/widget/#{website_token}/messages", params: { content: 'Hello' }, headers: headers

      expect(response).to have_http_status(:created)
      expect(webchat_config.inbox.messages.where.not(message_type: :activity).pluck(:content)).to eq(['Hello'])
    end
  end

  describe 'Public Widget API — Session Hijack & Impersonation Protections' do
    let!(:anon_webchat_config) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat',
        attrs: {
          name: 'Acme Open Webchat',
          tag: 'acme_widget_open',
          website_url: 'https://shop.demo.local',
          widget_settings: {
            security: { allowed_domains: 'shop.demo.local', hmac_mandatory: false }
          }
        }
      )
    end

    let!(:hmac_webchat_config) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat',
        attrs: {
          name: 'Acme Strict HMAC Webchat',
          tag: 'acme_widget_hmac',
          website_url: 'https://shop.demo.local',
          widget_settings: {
            security: { allowed_domains: 'shop.demo.local', hmac_mandatory: true }
          }
        }
      )
    end

    let(:origin_headers) { { 'Origin' => 'https://shop.demo.local' } }

    it '(a) ignores client-supplied source_id without visitor JWT and creates a new contact with no history' do
      wt = anon_webchat_config.inbox.channel.website_token

      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { name: 'Victim Visitor', email: 'victim.a@demo.local', phone_number: '+15550001001' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      victim_token = response.parsed_body['session_token']
      victim_pubsub = response.parsed_body['pubsub_token']
      victim_contact_id = response.parsed_body.dig('contact', 'id')
      victim_ci = ContactInbox.find_by!(inbox_id: anon_webchat_config.inbox_id, contact_id: victim_contact_id)

      post "/api/omni/v1/widget/#{wt}/messages",
           params: { content: 'Private victim order #4401' },
           headers: origin_headers.merge('Authorization' => "Bearer #{victim_token}")
      expect(response).to have_http_status(:created)

      # Attacker supplies victim's exact source_id without a valid visitor JWT
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { source_id: victim_ci.source_id, name: 'Hijacked Name', email: 'evil.a@demo.local' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('contact', 'id')).not_to eq(victim_contact_id)
      expect(response.parsed_body['pubsub_token']).not_to eq(victim_pubsub)
      expect(response.parsed_body['messages']).to eq([])

      victim_contact = Contact.find(victim_contact_id)
      expect(victim_contact.name).to eq('Victim Visitor')
      expect(victim_contact.email).to be_nil
      expect(victim_contact.phone_number).to be_nil
      expect(victim_contact.additional_attributes['unverified_email']).to eq('victim.a@demo.local')
      expect(victim_contact.additional_attributes['unverified_phone']).to eq('+15550001001')
    end

    it '(b) ignores identifier without a valid HMAC hash when hmac_mandatory is off and protects victim profile' do
      channel = anon_webchat_config.inbox.channel
      wt = channel.website_token
      valid_hash = OpenSSL::HMAC.hexdigest('SHA256', channel.hmac_token, 'cust-42')

      # Legitimate verified customer creates session and leaves history
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: {
             identifier: 'cust-42',
             identifier_hash: valid_hash,
             name: 'Original Customer',
             email: 'orig.b@demo.local'
           },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      victim_token = response.parsed_body['session_token']
      victim_pubsub = response.parsed_body['pubsub_token']
      victim_contact_id = response.parsed_body.dig('contact', 'id')

      post "/api/omni/v1/widget/#{wt}/messages",
           params: { content: 'Confidential account detail' },
           headers: origin_headers.merge('Authorization' => "Bearer #{victim_token}")
      expect(response).to have_http_status(:created)

      # Attacker supplies identifier without hash
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { identifier: 'cust-42', name: 'Impersonator', email: 'impersonator@demo.local' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      anon_id = response.parsed_body.dig('contact', 'id')
      expect(anon_id).not_to eq(victim_contact_id)
      expect(response.parsed_body['pubsub_token']).not_to eq(victim_pubsub)
      expect(response.parsed_body['messages']).to eq([])
      expect(Contact.find(anon_id).identifier).to be_nil

      # Attacker supplies identifier with wrong hash
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { identifier: 'cust-42', identifier_hash: 'deadbeef', name: 'Bad Hash Attacker' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('contact', 'id')).not_to eq(victim_contact_id)
      expect(response.parsed_body['messages']).to eq([])

      victim_contact = Contact.find(victim_contact_id)
      expect(victim_contact.name).to eq('Original Customer')
      expect(victim_contact.email).to eq('orig.b@demo.local')
    end

    it '(c) blocks cross-session takeover when HMAC is on and attacker sends own valid hash plus victim source_id' do
      channel = hmac_webchat_config.inbox.channel
      wt = channel.website_token
      victim_hash = OpenSSL::HMAC.hexdigest('SHA256', channel.hmac_token, 'victim-user')
      attacker_hash = OpenSSL::HMAC.hexdigest('SHA256', channel.hmac_token, 'attacker-user')

      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { identifier: 'victim-user', identifier_hash: victim_hash, name: 'Victim User' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      victim_token = response.parsed_body['session_token']
      victim_pubsub = response.parsed_body['pubsub_token']
      victim_contact_id = response.parsed_body.dig('contact', 'id')
      victim_ci = ContactInbox.find_by!(inbox_id: hmac_webchat_config.inbox_id, contact_id: victim_contact_id)

      post "/api/omni/v1/widget/#{wt}/messages",
           params: { content: 'Victim private HMAC chat' },
           headers: origin_headers.merge('Authorization' => "Bearer #{victim_token}")
      expect(response).to have_http_status(:created)

      # Attacker uses own valid HMAC + victim's source_id
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: {
             identifier: 'attacker-user',
             identifier_hash: attacker_hash,
             source_id: victim_ci.source_id,
             name: 'Attacker User'
           },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('contact', 'id')).not_to eq(victim_contact_id)
      expect(response.parsed_body['pubsub_token']).not_to eq(victim_pubsub)
      expect(response.parsed_body['messages']).to eq([])
      expect(Contact.find(victim_contact_id).name).to eq('Victim User')
    end

    it '(d) resumes an anonymous session with a valid previously issued visitor JWT and returns message history' do
      wt = anon_webchat_config.inbox.channel.website_token

      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { name: 'Sara Returning' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      initial_jwt = response.parsed_body['session_token']
      initial_pubsub = response.parsed_body['pubsub_token']
      initial_contact_id = response.parsed_body.dig('contact', 'id')

      post "/api/omni/v1/widget/#{wt}/messages",
           params: { content: 'Hello, checking my delivery status' },
           headers: origin_headers.merge('Authorization' => "Bearer #{initial_jwt}")
      expect(response).to have_http_status(:created)

      # Resume session with valid JWT (no source_id, no identifier)
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { email: 'sara.returning@demo.local' },
           headers: origin_headers.merge('Authorization' => "Bearer #{initial_jwt}")
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('contact', 'id')).to eq(initial_contact_id)
      expect(response.parsed_body.dig('contact', 'email')).to eq('sara.returning@demo.local')
      expect(response.parsed_body['pubsub_token']).to eq(initial_pubsub)
      expect(response.parsed_body['session_token']).to be_present
      expect(response.parsed_body['messages'].map { |m| m['content'] }).to eq(['Hello, checking my delivery status'])
    end

    it '(e) returns 200 with identical response shape when an anonymous visitor submits an existing contact email' do
      wt = anon_webchat_config.inbox.channel.website_token
      existing = Contact.create!(
        account: workspace,
        name: 'Existing Customer',
        email: 'x@demo.local',
        phone_number: '+15550009999'
      )
      existing_ci = ContactInbox.create!(
        contact: existing,
        inbox: anon_webchat_config.inbox,
        source_id: SecureRandom.uuid
      )
      convo = Conversation.create!(
        account: workspace,
        inbox: anon_webchat_config.inbox,
        contact: existing,
        contact_inbox: existing_ci
      )
      Message.create!(
        account: workspace,
        inbox: anon_webchat_config.inbox,
        conversation: convo,
        sender: existing,
        message_type: :incoming,
        content: 'Existing customer private history'
      )

      # Anonymous visitor on a new device submits the existing contact's email & phone
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { name: 'Returning Visitor', email: 'x@demo.local', phone_number: '+15550009999' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      known_body = response.parsed_body
      known_contact = Contact.find(known_body.dig('contact', 'id'))

      expect(known_contact.id).not_to eq(existing.id)
      expect(known_contact.email).to be_nil
      expect(known_contact.phone_number).to be_nil
      expect(known_contact.additional_attributes['unverified_email']).to eq('x@demo.local')
      expect(known_contact.additional_attributes['unverified_phone']).to eq('+15550009999')
      expect(known_body['messages']).to eq([])
      expect(known_body['pubsub_token']).not_to eq(existing_ci.pubsub_token)

      existing.reload
      expect(existing.name).to eq('Existing Customer')
      expect(existing.email).to eq('x@demo.local')
      expect(existing.phone_number).to eq('+15550009999')

      # Anonymous visitor submits an unknown email — response shape must be identical (no enumeration)
      post "/api/omni/v1/widget/#{wt}/sessions",
           params: { name: 'Returning Visitor', email: 'unknown@demo.local', phone_number: '+15550008888' },
           headers: origin_headers
      expect(response).to have_http_status(:ok)
      unknown_body = response.parsed_body

      expect(known_body.keys.sort).to eq(unknown_body.keys.sort)
      expect(known_body['contact'].keys.sort).to eq(unknown_body['contact'].keys.sort)
      expect(known_body.dig('contact', 'email')).to eq('x@demo.local')
      expect(unknown_body.dig('contact', 'email')).to eq('unknown@demo.local')
      expect(known_body['messages']).to eq(unknown_body['messages'])
    end
  end
end
