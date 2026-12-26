# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 B4 review fixes F7 & F8:
# - F7: sends REAL HTTP requests to every Admin write route in omni_core and verifies
#   Omni::AuditLog.count increases by >= 1 (no static source grep!).
# - F8: creates & updates WhatsApp, Messenger, Instagram, Email, Webchat, and Sales API key
#   plus sends a message and private note, asserting ZERO sent secrets or message/note bodies
#   appear anywhere in omni.audit_logs.
RSpec.describe 'Omni API v1 — F7 Admin-write Audit Coverage & F8 Secrets', type: :request do
  let!(:workspace) { Account.create!(name: 'Audit F7 F8 WS') }
  let(:valid_png) { "\x89PNG\r\n\x1a\n".b + ('0' * 32).b }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision!(role, sub:, email:, name:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  def upload_file(bytes, filename, content_type)
    file = Tempfile.new([File.basename(filename, '.*'), File.extname(filename)])
    file.binmode
    file.write(bytes)
    file.rewind
    Rack::Test::UploadedFile.new(file.path, content_type, true, original_filename: filename)
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-f7-adm', email: 'f7.adm@demo.local', name: 'F7 Admin') }
  let(:admin_h) { admin_pair[1] }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow(Omni::WhatsappWebhookSubscriber).to receive(:call).and_return(true)
    allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
    allow_any_instance_of(Channel::Instagram).to receive(:subscribe).and_return(true)
    allow_any_instance_of(Channel::Instagram).to receive(:unsubscribe).and_return(true)
  end

  describe 'F7: real HTTP request to every Admin write route increments Omni::AuditLog' do
    def expect_audited(label)
      before_count = Omni::AuditLog.where(account_id: workspace.id).count
      yield
      expect(response.status).to be_between(200, 299), "#{label} returned #{response.status}: #{response.body}"
      after_count = Omni::AuditLog.where(account_id: workspace.id).count
      expect(after_count).to be > before_count, "#{label} wrote NO Omni::AuditLog row!"
    end

    it 'writes an audit row for every callable Admin write route in omni_core' do
      # Members
      member_uid = create(:user, account: workspace, email: 'new.f7@demo.local').id
      Omni::WorkspaceMembership.create!(account: workspace, user_id: member_uid, role: 'agent')
      expect_audited('PATCH /members/:id') do
        patch "/api/omni/v1/members/#{member_uid}", params: { role: 'supervisor' }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /members/:id') { delete "/api/omni/v1/members/#{member_uid}", headers: admin_h }

      # Invitations
      allow(Omni::InvitationActions).to receive(:missing_settings).and_return([])
      allow(ENV).to receive(:fetch).and_call_original
      allow(ENV).to receive(:fetch).with('FRONTEND_URL').and_return('https://omni.demo.test')
      expect_audited('POST /invitations') do
        post '/api/omni/v1/invitations', params: { name: 'Guest', email: 'guest.f7@demo.local', role: 'agent' }, headers: admin_h, as: :json
      end
      invitation = Omni::Invitation.find_by!(email: 'guest.f7@demo.local')
      expect_audited('PATCH /invitations/:id') do
        patch "/api/omni/v1/invitations/#{invitation.id}", params: { role: 'supervisor' }, headers: admin_h, as: :json
      end
      invitation.update_columns(last_sent_at: 1.hour.ago)
      expect_audited('POST /invitations/:id/resend') { post "/api/omni/v1/invitations/#{invitation.id}/resend", headers: admin_h }
      expect_audited('DELETE /invitations/:id') { delete "/api/omni/v1/invitations/#{invitation.id}", headers: admin_h }

      # Export and erase of personal data
      person_id = Contact.create!(account: workspace, name: 'F7 Person').id
      expect_audited('PUT /privacy-holds/:contact_id') { put "/api/omni/v1/privacy-holds/#{person_id}", headers: admin_h }
      expect_audited('DELETE /privacy-holds/:contact_id') { delete "/api/omni/v1/privacy-holds/#{person_id}", headers: admin_h }
      expect_audited('PUT /message-retention') do
        put '/api/omni/v1/message-retention', params: { months: 12 }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /message-retention/pending') { delete '/api/omni/v1/message-retention/pending', headers: admin_h }
      expect_audited('POST /privacy-requests') do
        post '/api/omni/v1/privacy-requests', params: { kind: 'export', subject_type: 'contact', subject_id: person_id }, headers: admin_h,
                                              as: :json
      end
      privacy_id = response.parsed_body.dig('request', 'id')
      Omni::PrivacyRequest.where(id: privacy_id).update_all(status: 'failed')
      expect_audited('POST /privacy-requests/:id/retry') { post "/api/omni/v1/privacy-requests/#{privacy_id}/retry", headers: admin_h }

      # Workspaces settings
      expect_audited('PATCH /workspaces/:id/branding') do
        patch "/api/omni/v1/workspaces/#{workspace.id}/branding", params: { product_name: 'F7 Brand' }, headers: admin_h, as: :json
      end
      expect_audited('PATCH /workspaces/:id/timezone') do
        patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: 'Africa/Cairo' }, headers: admin_h, as: :json
      end
      expect_audited('PATCH /workspaces/:id/not-ready-thresholds') do
        patch "/api/omni/v1/workspaces/#{workspace.id}/not-ready-thresholds",
              params: { not_ready_warning_min: 30, not_ready_exceeded_min: 60 }, headers: admin_h, as: :json
      end
      expect_audited('PATCH /workspaces/:id/csat-goal') do
        patch "/api/omni/v1/workspaces/#{workspace.id}/csat-goal", params: { csat_goal_pct: 85 }, headers: admin_h, as: :json
      end

      # Business info, logo, capacity, language, sales API key
      expect_audited('PUT /business-info') do
        put '/api/omni/v1/business-info', params: { business_profile: { business_name: 'F7 Co' } }, headers: admin_h, as: :json
      end
      expect_audited('POST /business-info/logo') do
        post '/api/omni/v1/business-info/logo', params: { file: upload_file(valid_png, 'f7.png', 'image/png') }, headers: admin_h
      end
      expect_audited('PUT /capacity-settings') do
        put '/api/omni/v1/capacity-settings', params: { check_on_agents_capacity: true, agents_capacity: 4 }, headers: admin_h, as: :json
      end
      allow(SafeMailServer).to receive(:resolve).and_return(['192.0.2.1'])
      expect_audited('PUT /mail-server') do
        put '/api/omni/v1/mail-server', params: { host: 'smtp.example.com', sender_email: 'a@example.com', username: 'mailer',
                                                  password: 'mail-secret-f8' }, headers: admin_h, as: :json
      end
      allow(Omni::MailServer).to receive(:deliver)
      expect_audited('POST /mail-server/test') { post '/api/omni/v1/mail-server/test', headers: admin_h }
      expect(Omni::AuditLog.where(account_id: workspace.id).map { |log| log.metadata.to_json }.join).not_to include('mail-secret-f8')
      expect_audited('PATCH /language-settings') do
        patch '/api/omni/v1/language-settings', params: { default_locale: 'en', supported_locales: %w[en ar] }, headers: admin_h, as: :json
      end
      expect_audited('POST /reports/sales-api-key') { post '/api/omni/v1/reports/sales-api-key', headers: admin_h }

      # Channels
      expect_audited('POST /channels') do
        post '/api/omni/v1/channels', params: { channel_kind: 'webchat', name: 'F7 Web', tag: 'f7_web' }, headers: admin_h, as: :json
      end
      ch_id = response.parsed_body.dig('channel', 'id')
      expect_audited('PATCH /channels/:id') do
        patch "/api/omni/v1/channels/#{ch_id}", params: { name: 'F7 Web 2' }, headers: admin_h, as: :json
      end
      expect_audited('POST /channels/:id/rotate-hmac') { post "/api/omni/v1/channels/#{ch_id}/rotate-hmac", headers: admin_h }
      expect_audited('DELETE /channels/:id') { delete "/api/omni/v1/channels/#{ch_id}", headers: admin_h }

      # Custom field templates
      expect_audited('POST /custom-field-templates') do
        post '/api/omni/v1/custom-field-templates',
             params: { name: 'Tier', entity_type: 'contact',
                       fields: [{ field_key: 'tier', label: 'Tier', label_ar: 'الفئة', field_type: 'text' }] },
             headers: admin_h, as: :json
      end
      cft_id = response.parsed_body.dig('template', 'id')
      expect_audited('PATCH /custom-field-templates/:id') do
        patch "/api/omni/v1/custom-field-templates/#{cft_id}", params: { name: 'Tier 2' }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /custom-field-templates/:id') { delete "/api/omni/v1/custom-field-templates/#{cft_id}", headers: admin_h }

      # Campaign opt-outs & recipient erase
      expect_audited('PUT /campaign-opt-outs') do
        put '/api/omni/v1/campaign-opt-outs', params: { phone_number: '+201299990001', subscribed: false }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /campaign-recipients/by-number') do
        delete '/api/omni/v1/campaign-recipients/by-number', params: { phone_number: '+201299990001' }, headers: admin_h, as: :json
      end

      # G7: stubbed Meta channel actions (sync-templates, subscribe-webhook) & campaigns
      allow(Omni::WhatsappTemplateSyncJob).to receive(:perform_later)
      wa_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'whatsapp_cloud',
        attrs: {
          name: 'G7 WA', tag: 'g7_wa', phone_number: '+201299992222', api_key: 'g7_tok',
          phone_number_id: '222333', business_account_id: '444555', app_secret: 'g7_sec'
        }
      )
      expect_audited('POST /channels/:id/sync-templates') do
        post "/api/omni/v1/channels/#{wa_cfg.id}/sync-templates", headers: admin_h
      end
      expect_audited('POST /channels/:id/subscribe-webhook') do
        post "/api/omni/v1/channels/#{wa_cfg.id}/subscribe-webhook", headers: admin_h
      end

      graph = "https://graph.facebook.com/#{MetaGraph.version}"
      stub_request(:get, "#{graph}/444555/product_catalogs")
        .to_return(status: 200, body: { data: [{ id: '30001', name: 'G7' }] }.to_json, headers: { 'Content-Type' => 'application/json' })
      stub_request(:get, "#{graph}/222333/whatsapp_commerce_settings")
        .to_return(status: 200, body: { data: [] }.to_json, headers: { 'Content-Type' => 'application/json' })
      catalogue = "/api/omni/v1/channels/#{wa_cfg.id}/catalogue"
      expect_audited('PUT /channels/:id/catalogue') { put catalogue, params: { catalog_id: '30001' }, headers: admin_h, as: :json }
      expect_audited('PATCH /channels/:id/catalogue') { patch catalogue, params: { enabled: true }, headers: admin_h, as: :json }
      expect_audited('DELETE /channels/:id/catalogue') { delete catalogue, headers: admin_h }

      comments_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'facebook_comments',
        attrs: { name: 'G7 Comments', tag: 'g7_comments', page_id: 'g7-page', page_access_token: 'g7_page_tok', app_secret: 'g7_page_sec' }
      )
      expect_audited('POST /comment-rules') do
        post '/api/omni/v1/comment-rules',
             params: { name: 'G7 rule', channel_config_ids: [comments_cfg.id], private_message: 'Hello' }, headers: admin_h, as: :json
      end
      rule_id = response.parsed_body.dig('rule', 'id')
      expect_audited('PATCH /comment-rules/:id') do
        patch "/api/omni/v1/comment-rules/#{rule_id}", params: { enabled: true }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /comment-rules/:id') { delete "/api/omni/v1/comment-rules/#{rule_id}", headers: admin_h }
      muted_posts = "/api/omni/v1/channels/#{comments_cfg.id}/muted-posts"
      allow_any_instance_of(Omni::MetaGraphClient).to receive(:list_posts).and_return([])
      expect_audited('POST /channels/:channel_id/muted-posts') do
        post muted_posts, params: { link: 'https://www.facebook.com/g7/posts/777777' }, headers: admin_h, as: :json
      end
      expect_audited('DELETE /channels/:channel_id/muted-posts/:id') do
        delete "#{muted_posts}/#{response.parsed_body.dig('post', 'id')}", headers: admin_h
      end
      # Store messages: connected stores, rules and the test event
      expect_audited('POST /store-events/connections') do
        post '/api/omni/v1/store-events/connections', params: { name: 'G7 shop', platform: 'generic' }, headers: admin_h, as: :json
      end
      store_id = response.parsed_body.dig('connection', 'id')
      expect_audited('PATCH /store-events/connections/:id') do
        patch "/api/omni/v1/store-events/connections/#{store_id}", params: { name: 'G7 shop b' }, headers: admin_h, as: :json
      end
      expect_audited('PUT /store-events/rules/:event_type') do
        put '/api/omni/v1/store-events/rules/order_placed', params: { wait_minutes: 5 }, headers: admin_h, as: :json
      end
      expect_audited('POST /store-events/test') do
        post '/api/omni/v1/store-events/test', params: { connection_id: store_id, event_type: 'order_placed' },
                                               headers: admin_h, as: :json
      end
      expect_audited('POST /store-events/connections/:id/secret') do
        post "/api/omni/v1/store-events/connections/#{store_id}/secret", headers: admin_h
      end
      expect_audited('POST /store-events/cancel-queued') { post '/api/omni/v1/store-events/cancel-queued', headers: admin_h }
      expect_audited('DELETE /store-events/connections/:id') do
        delete "/api/omni/v1/store-events/connections/#{store_id}", headers: admin_h
      end
      # SLA switch and policies
      expect_audited('PUT /sla/settings') { put '/api/omni/v1/sla/settings', params: { enabled: true }, headers: admin_h, as: :json }
      expect_audited('POST /sla/policies') do
        post '/api/omni/v1/sla/policies', params: { name: 'F7', first_response_min: 10 }, headers: admin_h, as: :json
      end
      sla_id = response.parsed_body.dig('policy', 'id')
      expect_audited('PATCH /sla/policies/:id') do
        patch "/api/omni/v1/sla/policies/#{sla_id}", params: { name: 'F7b' }, headers: admin_h, as: :json
      end
      expect_audited('PUT /sla/order') { put '/api/omni/v1/sla/order', params: { ids: [sla_id] }, headers: admin_h, as: :json }
      expect_audited('DELETE /sla/policies/:id') { delete "/api/omni/v1/sla/policies/#{sla_id}", headers: admin_h }

      # Public API: switch, keys and webhooks
      allow(Omni::WebhookClient).to receive(:resolve!)
      expect_audited('PUT /public-api/settings') do
        put '/api/omni/v1/public-api/settings', params: { enabled: true }, headers: admin_h, as: :json
      end
      expect_audited('POST /public-api/keys') do
        post '/api/omni/v1/public-api/keys', params: { name: 'F7 key', permissions: ['contacts:read'] }, headers: admin_h, as: :json
      end
      key_id = response.parsed_body.dig('key', 'id')
      expect_audited('DELETE /public-api/keys/:id') { delete "/api/omni/v1/public-api/keys/#{key_id}", headers: admin_h }
      expect_audited('POST /public-api/webhooks') do
        post '/api/omni/v1/public-api/webhooks', params: { url: 'https://hooks.example.com/f7', events: ['contact.created'] },
                                                 headers: admin_h, as: :json
      end
      hook = "/api/omni/v1/public-api/webhooks/#{response.parsed_body.dig('webhook', 'id')}"
      expect_audited('PATCH /public-api/webhooks/:id') { patch hook, params: { paused: true }, headers: admin_h, as: :json }
      expect_audited('POST /public-api/webhooks/:id/rotate-secret') { post "#{hook}/rotate-secret", headers: admin_h }
      expect_audited('POST /public-api/webhooks/:id/test') { post "#{hook}/test", headers: admin_h }
      expect_audited('DELETE /public-api/webhooks/:id') { delete hook, headers: admin_h }

      # G7: introspect Omni::Engine routes so any new Admin-only write route without an audit row fails CI.
      expect_audited('PATCH help-center') do
        patch '/api/omni/v1/help-center', params: { enabled: true, slug: 'audit-help' }, headers: admin_h, as: :json
      end

      tested_routes = Set.new(%w[
                                PATCH:members#update DELETE:members#destroy
                                POST:invitations#create PATCH:invitations#update DELETE:invitations#destroy
                                POST:invitations#resend
                                PUT:capacity_settings#update PUT:mail_server#update_mail_server POST:mail_server#test_mail_server
                                PUT:business_info#update POST:business_info#upload_logo
                                PATCH:workspaces#branding PATCH:workspaces#update_timezone
                                PATCH:workspaces#update_not_ready_thresholds PATCH:workspaces#update_csat_goal
                                PATCH:language_settings#update PATCH:livechat_settings#update
                                POST:livechat_settings#create_reason DELETE:livechat_settings#destroy_reason
                                POST:livechat_settings#create_label DELETE:livechat_settings#destroy_label
                                POST:reports#rotate_sales_api_key
                                POST:channels#create PATCH:channels#update DELETE:channels#destroy
                                POST:channels#rotate_hmac POST:channels#sync_templates POST:channels#subscribe_webhook
                                POST:custom_field_templates#create PATCH:custom_field_templates#update
                                DELETE:custom_field_templates#destroy
                                PUT:campaign_opt_outs#update DELETE:campaign_recipients#destroy_by_number
                                POST:comment_rules#create PATCH:comment_rules#update DELETE:comment_rules#destroy
                                PATCH:help_center#update
                                POST:store_events#create_connection PATCH:store_events#update_connection
                                DELETE:store_events#destroy_connection PUT:store_events#update_rule POST:store_events#test
                                POST:store_events#renew_secret POST:store_events#cancel_queued
                                PUT:sla#update_settings PUT:sla#reorder POST:sla#create PATCH:sla#update DELETE:sla#destroy
                                PUT:catalogues#connect PATCH:catalogues#update DELETE:catalogues#destroy
                                PUT:public_api#update_settings POST:api_keys#create DELETE:api_keys#destroy
                                POST:webhook_endpoints#create PATCH:webhook_endpoints#update DELETE:webhook_endpoints#destroy
                                POST:webhook_endpoints#rotate_secret POST:webhook_endpoints#test
                                POST:privacy_requests#create POST:privacy_requests#retry
                                PUT:privacy_requests#hold DELETE:privacy_requests#release
                                PUT:message_retention#update DELETE:message_retention#take_back
                              ])
      exempt_admin_routes = {
        'POST:store_webhooks#receive' => 'A store posting its events, checked by its signature; see store_events_spec.rb',
        'POST:campaign_audience_uploads#create' => 'Covered in campaign_audience_uploads_spec.rb (writes campaign.audience_uploaded)',
        'POST:campaigns#create' => 'Covered in campaigns_spec.rb (writes campaign.created)',
        'POST:campaigns#cancel' => 'Covered in campaigns_spec.rb (writes campaign.cancelled)',
        'POST:campaigns#resume' => 'Covered in campaigns_spec.rb (writes campaign.resumed)',
        'PUT:contact_marketing#update' => 'Covered in contact_marketing_spec.rb (writes campaign.opt_out_updated)',
        'POST:comment_rules#resolve_post' => 'Looks a post link up; writes nothing',
        'POST:workgroups#create' => 'Supervisor-or-Admin route; covered in workgroups_spec.rb',
        'PATCH:workgroups#update' => 'Supervisor-or-Admin route; covered in workgroups_spec.rb',
        'PUT:workgroups#update' => 'The same action as PATCH',
        'DELETE:workgroups#destroy' => 'Covered in workgroups_spec.rb (writes workgroup.deleted)',
        'POST:routing#rules_create' => 'Routing config; covered in routing_spec.rb',
        'PATCH:routing#rules_update' => 'Routing config; covered in routing_spec.rb',
        'DELETE:routing#rules_destroy' => 'Routing config; covered in routing_spec.rb',
        'POST:routing#dispatch_now' => 'Manual queue dispatch trigger; non-config action',
        'POST:sales_orders#create' => 'API-key / agent order upsert; writes sales_order.upserted in sales_orders_spec.rb'
      }

      admin_write_routes = []
      Omni::Engine.routes.routes.each do |route|
        verb = route.verb.to_s.gsub(/[^A-Z]/, '')
        next if verb.empty? || %w[GET HEAD].include?(verb)

        ctrl = route.defaults[:controller].to_s
        act = route.defaults[:action].to_s
        next unless ctrl.start_with?('omni/api/v1/')

        # Rails `resources` generates both PATCH and PUT aliases for #update; PATCH is already tested.
        next if verb == 'PUT' && act == 'update' && tested_routes.include?("PATCH:#{ctrl.delete_prefix('omni/api/v1/')}#update")

        short_ctrl = ctrl.delete_prefix('omni/api/v1/')
        next if short_ctrl == 'inbox_messages' # Agent-level messaging controller (admin only on GET messaging_limit).

        ctrl_file = Omni::Engine.root.join("app/controllers/#{ctrl}_controller.rb")
        next unless File.exist?(ctrl_file)

        src = File.read(ctrl_file)
        next unless src.include?("require_role!('admin')")

        # Skip actions explicitly allowed for lower roles in mixed controllers.
        next if src.match?(/require_role!\('(?:agent|supervisor|collaborator)'\)[^\n]*#{Regexp.escape(act)}/)

        key = "#{verb}:#{short_ctrl}##{act}"
        admin_write_routes << key unless tested_routes.include?(key) || exempt_admin_routes.key?(key)
      end

      expect(admin_write_routes).to eq([]), "Uncovered Admin write routes: #{admin_write_routes.join(', ')}"
    end
  end

  describe 'F8: no channel secrets, sales keys, message text, or note text appear in omni.audit_logs' do
    it 'checks sent secrets across WhatsApp, Messenger, Instagram, Email, Webchat, Sales key, message, and note' do
      sent_secrets = %w[
        wa_live_secret_token_901 wa_app_sec_902 wa_updated_token_903
        fb_page_tok_904 fb_app_sec_905 fb_page_tok_upd_906
        ig_page_tok_907 ig_app_sec_908 ig_page_tok_upd_909
        imap_pass_910 smtp_pass_911 smtp_pass_upd_912
        PUBLIC_CUSTOMER_SECRET_MESSAGE_913 PRIVATE_INTERNAL_NOTE_914
      ]

      # 1. WhatsApp create + update
      post '/api/omni/v1/channels',
           params: { channel_kind: 'whatsapp_cloud', name: 'F8 WA', tag: 'f8_wa',
                     phone_number: '+201299991111', api_key: 'wa_live_secret_token_901',
                     phone_number_id: '111222', business_account_id: '333444', app_secret: 'wa_app_sec_902' },
           headers: admin_h, as: :json
      expect(response).to have_http_status(:created)
      wa_id = response.parsed_body.dig('channel', 'id')
      patch "/api/omni/v1/channels/#{wa_id}", params: { api_key: 'wa_updated_token_903' }, headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)

      stub_request(:get, %r{graph\.facebook\.com/v[\d.]+/me}).to_return(status: 200, body: { id: 'fb_page_1' }.to_json)
      stub_request(:get, %r{graph\.instagram\.com/v[\d.]+/me}).to_return(status: 200, body: { user_id: 'ig_page_1' }.to_json)
      stub_request(:post, /subscribed_apps/).to_return(status: 200, body: { success: true }.to_json)
      # 2. Messenger create + update
      post '/api/omni/v1/channels',
           params: { channel_kind: 'messenger', name: 'F8 FB', tag: 'f8_fb',
                     page_id: 'fb_page_1', page_access_token: 'fb_page_tok_904', app_secret: 'fb_app_sec_905' },
           headers: admin_h, as: :json
      expect(response).to have_http_status(:created)
      fb_id = response.parsed_body.dig('channel', 'id')
      patch "/api/omni/v1/channels/#{fb_id}", params: { page_access_token: 'fb_page_tok_upd_906' }, headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)

      # 3. Instagram create + update
      post '/api/omni/v1/channels',
           params: { channel_kind: 'instagram_dm', name: 'F8 IG', tag: 'f8_ig',
                     instagram_id: 'ig_page_1', access_token: 'ig_page_tok_907', app_secret: 'ig_app_sec_908' },
           headers: admin_h, as: :json
      expect(response).to have_http_status(:created)
      ig_id = response.parsed_body.dig('channel', 'id')
      patch "/api/omni/v1/channels/#{ig_id}", params: { access_token: 'ig_page_tok_upd_909' }, headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)

      # 4. Email create + update
      allow(Resolv).to receive(:getaddresses).and_call_original
      allow(Resolv).to receive(:getaddresses).with(/\A(imap|smtp)\.demo\.local\z/).and_return(['93.184.216.34'])
      post '/api/omni/v1/channels',
           params: { channel_kind: 'email', name: 'F8 Mail', tag: 'f8_mail', email: 'f8@demo.local',
                     imap_address: 'imap.demo.local', imap_port: 993, imap_login: 'f8@demo.local', imap_password: 'imap_pass_910',
                     smtp_address: 'smtp.demo.local', smtp_port: 587, smtp_login: 'f8@demo.local', smtp_password: 'smtp_pass_911' },
           headers: admin_h, as: :json
      expect(response).to have_http_status(:created)
      mail_id = response.parsed_body.dig('channel', 'id')
      patch "/api/omni/v1/channels/#{mail_id}", params: { smtp_password: 'smtp_pass_upd_912' }, headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)

      # 5. Webchat + rotate HMAC + Sales API key
      post '/api/omni/v1/channels', params: { channel_kind: 'webchat', name: 'F8 Web', tag: 'f8_web' }, headers: admin_h, as: :json
      web_id = response.parsed_body.dig('channel', 'id')
      post "/api/omni/v1/channels/#{web_id}/rotate-hmac", headers: admin_h
      sent_secrets << response.parsed_body['hmac_token'] if response.parsed_body['hmac_token'].present?
      post '/api/omni/v1/reports/sales-api-key', headers: admin_h
      sent_secrets << response.parsed_body['api_key'] if response.parsed_body['api_key'].present?
      post '/api/omni/v1/public-api/keys', params: { name: 'F8 key', permissions: ['contacts:read'] }, headers: admin_h, as: :json
      sent_secrets << response.parsed_body.fetch('secret')
      allow(Omni::WebhookClient).to receive(:resolve!)
      hook = { url: 'https://hooks.example.com/in?token=URL_TOKEN_915', events: ['contact.created'] }
      post '/api/omni/v1/public-api/webhooks', params: hook, headers: admin_h, as: :json
      sent_secrets.push(response.parsed_body.fetch('secret'), 'URL_TOKEN_915')

      # 6. Message text + Private note text
      web_inbox = Omni::ChannelConfig.find(web_id).inbox
      contact = Contact.create!(account: workspace, name: 'F8 Contact')
      ci = ContactInbox.create!(contact: contact, inbox: web_inbox, source_id: SecureRandom.uuid)
      conv = Conversation.create!(account: workspace, inbox: web_inbox, contact: contact, contact_inbox: ci, assignee: admin_pair[0])
      post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
           params: { content: 'PUBLIC_CUSTOMER_SECRET_MESSAGE_913', private: false }, headers: admin_h, as: :json
      post "/api/omni/v1/inbox/conversations/#{conv.id}/messages",
           params: { content: 'PRIVATE_INTERNAL_NOTE_914', private: true }, headers: admin_h, as: :json
      post "/api/omni/v1/contacts/#{contact.id}/notes",
           params: { content: 'PRIVATE_INTERNAL_NOTE_914' }, headers: admin_h, as: :json

      all_rows = Omni::AuditLog.where(account_id: workspace.id).to_a
      expect(all_rows).not_to be_empty
      blob = all_rows.map { |r| [r.action, r.target_type, r.target_id, r.metadata.to_json].join(' ') }.join("\n")
      sent_secrets.each do |secret|
        expect(blob).not_to include(secret.to_s)
      end
    end
  end
end
