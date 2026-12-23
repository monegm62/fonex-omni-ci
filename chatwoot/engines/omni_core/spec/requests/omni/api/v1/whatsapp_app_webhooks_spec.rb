# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'WhatsApp app-level webhooks, multi-entry routing, and subscriptions', type: :request do
  let!(:account_a) { Account.create!(name: 'App WH WS A') }
  let!(:account_b) { Account.create!(name: 'App WH WS B') }

  before do
    InstallationConfig.where(name: 'WHATSAPP_APP_SECRET').delete_all
    GlobalConfig.clear_cache
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
  end

  def sign(body, secret)
    "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, body)}"
  end

  def create_wa(account, phone:, pn_id:, waba_id:, secret:, verify_token:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: {
        'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => waba_id,
        'app_secret' => secret, 'webhook_verify_token' => verify_token
      }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag)
    ch
  end

  it 'verifies app-level GET /webhooks/whatsapp and enforces signatures including multi-WABA checks' do
    create_wa(account_a, phone: '+201200003101', pn_id: 'pn-aw-a', waba_id: 'waba-aw-a',
                         secret: 'secret-a', verify_token: 'verify-aw-a', tag: 'aw_a')
    create_wa(account_b, phone: '+201200003201', pn_id: 'pn-aw-b', waba_id: 'waba-aw-b',
                         secret: 'secret-b', verify_token: 'verify-aw-b', tag: 'aw_b')

    get '/webhooks/whatsapp',
        params: { 'hub.mode' => 'subscribe', 'hub.verify_token' => 'verify-aw-a', 'hub.challenge' => 'ok-77' }
    expect(response).to have_http_status(:ok)
    expect(response.body).to eq('ok-77')

    get '/webhooks/whatsapp',
        params: { 'hub.mode' => 'subscribe', 'hub.verify_token' => 'wrong', 'hub.challenge' => 'ok-77' }
    expect(response).to have_http_status(:unauthorized)

    # Single-WABA account-level event (no phone_number_id / metadata) signed with channel secret -> accepted.
    body_a = {
      object: 'whatsapp_business_account',
      entry: [{
        id: 'waba-aw-a',
        changes: [{ field: 'message_template_status_update',
                    value: { event: 'PAUSED', message_template_name: 'x' } }]
      }]
    }.to_json

    allow(Webhooks::WhatsappEventsJob).to receive(:perform_later)
    post '/webhooks/whatsapp', params: body_a, headers: { 'CONTENT_TYPE' => 'application/json' }
    expect(response).to have_http_status(:unauthorized)

    post '/webhooks/whatsapp', params: body_a,
                               headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => sign(body_a, 'secret-a') }
    expect(response).to have_http_status(:ok)
    expect(Webhooks::WhatsappEventsJob).to have_received(:perform_later).once

    # Forged cross-WABA payload signed only with WABA A's secret -> rejected.
    mixed = {
      object: 'whatsapp_business_account',
      entry: [
        { id: 'waba-aw-a', changes: [{ field: 'account_alerts', value: { alert_type: 'INFO' } }] },
        { id: 'waba-aw-b', changes: [{ field: 'account_update', value: { event: 'DISABLED_UPDATE' } }] }
      ]
    }.to_json
    post '/webhooks/whatsapp', params: mixed,
                               headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => sign(mixed, 'secret-a') }
    expect(response).to have_http_status(:unauthorized)
  end

  it 'processes every entry and every change in WhatsappEventsJob' do
    ch1 = create_wa(account_a, phone: '+201200003102', pn_id: 'pn-me-1', waba_id: 'waba-me-a',
                               secret: 'sec-me', verify_token: 'vt-me-1', tag: 'me_1')
    ch2 = create_wa(account_a, phone: '+201200003103', pn_id: 'pn-me-2', waba_id: 'waba-me-a',
                               secret: 'sec-me', verify_token: 'vt-me-2', tag: 'me_2')
    camp = Omni::Campaign.create!(
      account: account_a, channel_config: Omni::ChannelConfig.find_by!(inbox_id: ch1.inbox.id), inbox: ch1.inbox,
      name: 'Multi Entry Camp', template_name: 'promo_me', template_language: 'en_US',
      template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
    )
    allow(Omni::WhatsappTemplateSyncJob).to receive(:perform_later)

    payload = {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba-me-a',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '201200003102', phone_number_id: 'pn-me-1' },
                contacts: [{ wa_id: '201200008001', profile: { name: 'Customer One' } }],
                messages: [{ from: '201200008001', id: 'wamid.me.1', type: 'text', text: { body: 'First entry' } }]
              }
            },
            {
              field: 'message_template_status_update',
              value: { event: 'PAUSED', message_template_name: 'promo_me', message_template_language: 'en_US' }
            }
          ]
        },
        {
          id: 'waba-me-a',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '201200003103', phone_number_id: 'pn-me-2' },
                contacts: [{ wa_id: '201200008002', profile: { name: 'Customer Two' } }],
                messages: [{ from: '201200008002', id: 'wamid.me.2', type: 'text', text: { body: 'Second entry' } }]
              }
            }
          ]
        }
      ]
    }.with_indifferent_access

    Webhooks::WhatsappEventsJob.perform_now(payload)

    expect(Message.find_by(source_id: 'wamid.me.1')&.inbox_id).to eq(ch1.inbox.id)
    expect(Message.find_by(source_id: 'wamid.me.2')&.inbox_id).to eq(ch2.inbox.id)
    expect(camp.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')
  end

  it 'subscribes to the required WhatsApp account and template webhook fields' do
    expected = %w[
      messages smb_message_echoes message_template_status_update template_category_update
      message_template_quality_update account_update account_alerts
      business_capability_update user_preferences phone_number_quality_update account_review_update
    ]
    expect(Whatsapp::FacebookApiClient::WEBHOOK_DEFAULT_FIELDS).to include(*expected)

    ch = create_wa(account_a, phone: '+201200003104', pn_id: 'pn-sub-1', waba_id: 'waba-sub-1',
                              secret: 'sec-sub', verify_token: 'vt-sub', tag: 'sub_1')
    fields = Whatsapp::WebhookSetupService.new(ch).send(:subscribed_fields)
    expect(fields).to include(*expected)
  end

  it 'routes Messenger messaging_policy_enforcement through MetaWebhooksController with audit only' do
    page_ch = Channel::FacebookPage.create!(
      account: account_a, page_id: 'page-enf-9', page_access_token: 'tok-p', user_access_token: 'tok-u'
    )
    page_inbox = Inbox.create!(account: account_a, name: 'FB Enf', channel: page_ch)
    cfg = Omni::ChannelConfig.create!(
      account: account_a, inbox: page_inbox, channel_kind: 'messenger',
      tag: 'fb_enf_9', external_account_id: 'page-enf-9'
    )
    cfg.credentials = { 'app_secret' => 'fb-enf-secret' }
    cfg.save!

    body = {
      object: 'page',
      entry: [{ id: 'page-enf-9', changes: [{ field: 'messaging_policy_enforcement', value: { action: 'warning' } }] }]
    }.to_json

    post '/api/omni/v1/webhooks/meta/comments',
         params: body,
         headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => sign(body, 'fb-enf-secret') }

    expect(response).to have_http_status(:ok)
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'meta.page_policy_enforcement')).to exist
  end
end
