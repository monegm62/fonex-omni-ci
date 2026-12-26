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

  # wa-6: a company's admin has only the token of their own number.
  it 'takes the verify token of one number as proof for its business account, and of no other' do
    mine, sibling, other = [%w[a 3111 one], %w[a 3112 one],
                            %w[b 3113 two]].map.with_index do |(workspace, number, waba), i|
      create_wa(workspace == 'a' ? account_a : account_b, phone: "+20120000#{number}", pn_id: "pn-vt-#{i}", waba_id: "waba-vt-#{waba}",
                                                          secret: "secret-#{waba}", verify_token: "verify-vt-#{i}", tag: "vt_#{i}")
    end

    get '/webhooks/whatsapp', params: { 'hub.mode' => 'subscribe', 'hub.verify_token' => 'verify-vt-0', 'hub.challenge' => 'ok' }

    expect(response.body).to eq('ok')
    expect([mine, sibling, other].map { |ch| Omni::WhatsappAppWebhook.seen?(ch.reload) }).to eq([true, true, false])
  end

  it 'accuses no number from before the mark was kept for each number' do
    InstallationConfig.create!(name: Omni::WhatsappAppWebhook::VERIFIED, value: true, created_at: 3.days.ago)
    older = create_wa(account_a, phone: '+201200003123', pn_id: 'pn-am-3', waba_id: 'waba-am-3', secret: 's3', verify_token: 'v3',
                                 tag: 'am_3')
    newer = create_wa(account_b, phone: '+201200003124', pn_id: 'pn-am-4', waba_id: 'waba-am-4', secret: 's4', verify_token: 'v4',
                                 tag: 'am_4')
    older.update_columns(created_at: 9.days.ago)
    newer.update_columns(created_at: 2.days.ago)
    Omni::ChannelHealthSweepJob.perform_now

    expect(Omni::AuditLog.where(action: 'whatsapp.app_webhook_missing').pluck(:account_id)).to eq([account_b.id])
    expect(Omni::WhatsappAppWebhook.seen?(older.reload)).to be(false)
  end

  it 'rings the bell once for a number whose account events never came, after a day' do
    silent = create_wa(account_a, phone: '+201200003121', pn_id: 'pn-am-1', waba_id: 'waba-am-1', secret: 's1', verify_token: 'v1',
                                  tag: 'am_1')
    seen = create_wa(account_b, phone: '+201200003122', pn_id: 'pn-am-2', waba_id: 'waba-am-2', secret: 's2', verify_token: 'v2',
                                tag: 'am_2')
    Omni::WhatsappAccountEventHandler.handle_change!(
      waba_id: 'waba-am-2', change: { field: 'user_preferences', value: { user_preferences: [] } }
    )
    expect(Omni::WhatsappAppWebhook.seen?(seen.reload)).to be(true)
    alerts = -> { Omni::AuditLog.where(account_id: [account_a.id, account_b.id]).alerts }

    Omni::ChannelHealthSweepJob.perform_now
    expect(alerts.call).to be_empty

    [silent, seen].each { |ch| ch.update_columns(created_at: 2.days.ago) }
    2.times { Omni::ChannelHealthSweepJob.perform_now }
    expect(alerts.call.pluck(:action, :account_id)).to eq([['whatsapp.app_webhook_missing', account_a.id]])
    expect(alerts.call.first.metadata).to eq('channel' => 'WA am_1')
  end

  # A45: "medium" is read after the queue of customers' messages, by the same worker.
  it 'puts delivery reports behind customers\' messages' do
    create_wa(account_a, phone: '+201200003131', pn_id: 'pn-q-1', waba_id: 'waba-q-1', secret: 'sq', verify_token: 'vq', tag: 'q_1')
    queue_of = lambda do |*values|
      body = { object: 'whatsapp_business_account', entry: [{ id: 'waba-q-1', changes: values.map do |value|
        { field: 'messages', value: value }
      end }] }.to_json
      post '/webhooks/whatsapp', params: body, headers: { 'CONTENT_TYPE' => 'application/json', 'X-Hub-Signature-256' => sign(body, 'sq') }
      expect(response).to have_http_status(:ok)
      ActiveJob::Base.queue_adapter.enqueued_jobs.reverse.find { |job| job['job_class'] == 'Webhooks::WhatsappEventsJob' }['queue_name']
    end
    report = { metadata: { phone_number_id: 'pn-q-1' }, statuses: [{ id: 'w1', status: 'delivered' }] }
    message = { metadata: { phone_number_id: 'pn-q-1' },
                messages: [{ id: 'w2', from: '201200003132', type: 'text', text: { body: 'STOP' } }] }

    expect(queue_of.call(report)).to eq('medium')
    expect(queue_of.call(message)).to eq('omni_inbound')
    expect(queue_of.call(report, message)).to eq('omni_inbound')

    # Three of these for each person of a campaign: behind everything a person waits for.
    of_campaign = report.merge(statuses: [{ id: 'w3', status: 'read', biz_opaque_callback_data: 'omni-cr:7' }])
    expect(queue_of.call(of_campaign)).to eq('omni_reports')
    expect(queue_of.call(of_campaign, report)).to eq('medium')
    expect(queue_of.call(of_campaign, message)).to eq('omni_inbound')
    # A refusal can stop the campaign or take a person off the list: it does not wait behind a backlog.
    refused = report.merge(statuses: [{ id: 'w4', status: 'failed', biz_opaque_callback_data: 'omni-cr:8' }])
    expect(queue_of.call(of_campaign, refused)).to eq('medium')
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
end
