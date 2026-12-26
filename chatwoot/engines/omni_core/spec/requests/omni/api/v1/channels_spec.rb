# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Channels, License Limits, Meta Comments Webhooks & Actions', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'admin', email: 'admin@demo.local', sub: 'sub-ch-admin')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  describe 'Channel CRUD, RBAC, Tag validation, Secrets masking, and License Limits' do
    it 'creates, lists, updates, rotates HMAC, and deletes a Webchat channel while enforcing unique tag' do
      headers = auth_headers

      post '/api/omni/v1/channels',
           params: {
             channel_kind: 'webchat',
             name: 'Acme Online Support',
             tag: 'Acme_Webchat',
             website_url: 'https://acme.demo.local',
             widget_settings: {
               appearance: { primary_color: '#0C646E', show_powered_by: true },
               security: { allowed_domains: 'acme.demo.local', hmac_mandatory: true }
             }
           },
           headers: headers

      expect(response).to have_http_status(:created)
      body = response.parsed_body['channel']
      expect(body['tag']).to eq('Acme_Webchat')
      expect(body.dig('deploy', 'web_snippet')).to include('fonex-omni-widget.iife.js')
      expect(body.dig('channel_details', 'hmac_mandatory')).to be(true)

      channel_id = body['id']

      # Duplicate tag or tag with spaces is rejected
      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Bad Tag', tag: 'has spaces' },
           headers: headers
      expect(response).to have_http_status(:unprocessable_entity)

      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Dup Tag', tag: 'acme_webchat' },
           headers: headers
      expect(response).to have_http_status(:unprocessable_entity)

      # Search and list with license limits summary
      get '/api/omni/v1/channels', params: { q: 'acme' }, headers: headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['channels'].length).to eq(1)
      expect(response.parsed_body.dig('limits', 'webchat', 'used')).to eq(1)
      expect(response.parsed_body.dig('limits', 'webchat', 'limit')).to eq(4)

      # Rotate HMAC secret
      post "/api/omni/v1/channels/#{channel_id}/rotate-hmac", headers: headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['hmac_token']).to be_present

      # Update toggle & appearance
      patch "/api/omni/v1/channels/#{channel_id}",
            params: { enabled: false, widget_settings: { appearance: { show_powered_by: false } } },
            headers: headers,
            as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body.dig('channel', 'enabled')).to be(false)
      expect(response.parsed_body.dig('channel', 'widget_settings', 'appearance', 'show_powered_by')).to be(false)

      patch "/api/omni/v1/channels/#{channel_id}",
            params: { inactivity_settings: { enabled: true, close_after_minutes: 30, closing_text: 'Bye' } },
            headers: headers, as: :json
      expect(response.parsed_body.dig('channel', 'inactivity_settings')).to include('enabled' => true, 'close_after_minutes' => 30)

      # Delete channel
      delete "/api/omni/v1/channels/#{channel_id}", headers: headers
      expect(response).to have_http_status(:ok)
      expect(Omni::ChannelConfig.where(id: channel_id)).not_to exist
    end

    it 'enforces per-type channel limits from Omni::License' do
      Omni::License.create!(account: workspace, channel_limits: { 'webchat' => 1 })
      headers = auth_headers

      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Web 1', tag: 'web_1' },
           headers: headers
      expect(response).to have_http_status(:created)

      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Web 2', tag: 'web_2' },
           headers: headers
      expect(response).to have_http_status(:unprocessable_entity)
      expect(response.parsed_body['message']).to match(/limit/i)
    end

    it 'creates WhatsApp Cloud (rejecting non-cloud), Messenger, Instagram DM, and Email without leaking secrets' do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
      allow_any_instance_of(Channel::Instagram).to receive(:subscribe).and_return(true)
      stub_request(:get, %r{graph\.facebook\.com/v[\d.]+/me}).to_return(status: 200, body: { id: 'p-1' }.to_json)
      stub_request(:get, %r{graph\.instagram\.com/v[\d.]+/me}).to_return(status: 200, body: { user_id: 'ig-1' }.to_json)

      headers = auth_headers

      # Reject non-cloud WhatsApp provider (A12)
      post '/api/omni/v1/channels',
           params: { channel_kind: 'whatsapp_cloud', provider: 'default', name: 'Bad WA', tag: 'bad_wa', phone_number: '+15550001111' },
           headers: headers
      expect(response).to have_http_status(:unprocessable_entity)

      # Official WhatsApp Cloud
      post '/api/omni/v1/channels',
           params: {
             channel_kind: 'whatsapp_cloud',
             name: 'Acme WhatsApp',
             tag: 'acme_wa',
             phone_number: '+15550001111',
             phone_number_id: 'pn-101',
             business_account_id: 'waba-202',
             api_key: 'wa-super-secret-9999',
             app_secret: 'meta-app-secret-8888'
           },
           headers: headers
      expect(response).to have_http_status(:created)
      expect(response.body).not_to include('wa-super-secret-9999')
      expect(response.parsed_body.dig('channel', 'masked_credentials', 'api_key', 'last4')).to eq('9999')

      wa_id = response.parsed_body.dig('channel', 'id')
      post "/api/omni/v1/channels/#{wa_id}/sync-templates", headers: headers
      expect(response).to have_http_status(:accepted)

      # Messenger, Instagram DM, Email
      post '/api/omni/v1/channels',
           params: { channel_kind: 'messenger', name: 'Acme FB', tag: 'acme_fb', page_id: 'p-1', page_access_token: 'tok-fb-4321' },
           headers: headers
      expect(response).to have_http_status(:created)

      post '/api/omni/v1/channels',
           params: { channel_kind: 'instagram_dm', name: 'Acme IG', tag: 'acme_ig', instagram_id: 'ig-1', access_token: 'tok-ig-5678' },
           headers: headers
      expect(response).to have_http_status(:created)

      post '/api/omni/v1/channels',
           params: { channel_kind: 'email', name: 'Acme Email', tag: 'acme_mail', email: 'support@acme.demo.local' },
           headers: headers
      expect(response).to have_http_status(:created)
    end

    it 'forbids agent and supervisor from creating or modifying channels (403)' do
      agent_headers = auth_headers(role: 'agent', email: 'agent@demo.local', sub: 'sub-ch-agent')
      sup_headers = auth_headers(role: 'supervisor', email: 'sup@demo.local', sub: 'sub-ch-sup')

      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Blocked', tag: 'blocked_1' },
           headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      post '/api/omni/v1/channels',
           params: { channel_kind: 'webchat', name: 'Blocked 2', tag: 'blocked_2' },
           headers: sup_headers
      expect(response).to have_http_status(:forbidden)
    end
  end

  describe 'Facebook/Instagram Comments Webhook & Actions (Reply, Reply in DM, Hide, Delete)' do
    it 'verifies webhook challenge, rejects invalid signature, ingests comment, and executes actions with RBAC' do
      admin_headers = auth_headers
      agent_headers = auth_headers(role: 'agent', email: 'agent.cmt@demo.local', sub: 'sub-cmt-agent')

      post '/api/omni/v1/channels',
           params: {
             channel_kind: 'facebook_comments',
             name: 'Acme FB Comments',
             tag: 'acme_fb_cmt',
             page_id: 'page-777',
             page_access_token: 'fb-page-token-7777',
             app_secret: 'fb-webhook-secret',
             webhook_verify_token: 'verify-secret-xyz'
           },
           headers: admin_headers
      expect(response).to have_http_status(:created)
      channel_id = response.parsed_body.dig('channel', 'id')

      # GET challenge verification
      get '/api/omni/v1/webhooks/meta/comments',
          params: { 'hub.mode' => 'subscribe', 'hub.verify_token' => 'verify-secret-xyz', 'hub.challenge' => 'challenge-42' }
      expect(response).to have_http_status(:ok)
      expect(response.body).to eq('challenge-42')

      payload_json = JSON.generate({
                                     object: 'page',
                                     entry: [
                                       {
                                         id: 'page-777',
                                         changes: [
                                           {
                                             field: 'feed',
                                             value: {
                                               item: 'comment',
                                               verb: 'add',
                                               post_id: 'page-777_post-9',
                                               comment_id: 'cmt-900',
                                               from: { id: 'u-1', name: 'Hana Demo' },
                                               message: 'Do you ship to Cairo?'
                                             }
                                           }
                                         ]
                                       }
                                     ]
                                   })

      # Invalid signature -> 401
      post '/api/omni/v1/webhooks/meta/comments',
           params: payload_json,
           headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => 'sha256=invalid' }
      expect(response).to have_http_status(:unauthorized)

      # Valid signature -> enqueues & executes ingest
      valid_sig = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', 'fb-webhook-secret', payload_json)}"
      expect(Omni::MetaCommentIngestJob).to receive(:perform_later).and_call_original
      post '/api/omni/v1/webhooks/meta/comments',
           params: payload_json,
           headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => valid_sig }
      expect(response).to have_http_status(:ok)

      # Run ingest job synchronously for action assertions
      cfg = Omni::ChannelConfig.find(channel_id)
      event = Omni::MetaCommentsWebhookService.extract_events(JSON.parse(payload_json)).first
      comment = Omni::MetaCommentsWebhookService.new.ingest!(channel_config: cfg, event: event)

      get "/api/omni/v1/channels/#{channel_id}/comments", headers: agent_headers
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['comments'].first['external_comment_id']).to eq('cmt-900')

      graph_double = instance_double(Omni::MetaGraphClient)
      allow(Omni::MetaGraphClient).to receive(:new).and_return(graph_double)
      allow(graph_double).to receive_messages(
        reply_to_comment: { 'id' => 'reply-1' },
        reply_in_dm: { 'message_id' => 'dm-1' },
        set_comment_hidden: { 'success' => true },
        delete_comment: { 'success' => true }
      )

      # Agent can reply & reply in DM, but cannot hide or delete (403)
      post "/api/omni/v1/social-comments/#{comment.id}/reply", params: { message: 'Yes, we do!' }, headers: agent_headers
      expect(response).to have_http_status(:ok)

      post "/api/omni/v1/social-comments/#{comment.id}/reply-dm", params: { message: 'Sent details via DM.' }, headers: agent_headers
      expect(response).to have_http_status(:ok)

      post "/api/omni/v1/social-comments/#{comment.id}/toggle-hide", headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      delete "/api/omni/v1/social-comments/#{comment.id}", headers: agent_headers
      expect(response).to have_http_status(:forbidden)

      # Admin/Supervisor can hide & delete
      post "/api/omni/v1/social-comments/#{comment.id}/toggle-hide", headers: admin_headers
      expect(response).to have_http_status(:ok)
      expect(comment.reload.is_hidden).to be(true)

      delete "/api/omni/v1/social-comments/#{comment.id}", headers: admin_headers
      expect(response).to have_http_status(:ok)
      expect(comment.reload.is_deleted).to be(true)
    end
  end
end
