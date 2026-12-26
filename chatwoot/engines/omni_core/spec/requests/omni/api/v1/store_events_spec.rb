# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Messages for store events: the public webhook address, the rules and what is sent. Nothing reaches Meta:
# every send is stubbed. All names, numbers and ids are invented.
RSpec.describe 'Omni API v1 — messages for store events', type: :request do
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  let!(:account) { Account.create!(name: 'Store WS') }
  let!(:channel) { whatsapp_channel(account, '+15550100001', 'pn-store-1') }
  let!(:cfg) { channel_config(account, channel, 'store_1') }
  let(:sent) { [] }
  let(:phone) { '+201200005555' }

  around do |example|
    previous = ActiveJob::Base.queue_adapter
    ActiveJob::Base.queue_adapter = :test
    example.run
  ensure
    ActiveJob::Base.queue_adapter = previous
  end

  before do
    switch_on(account)
    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-store-\d/messages\z}).to_return do |req|
      sent << JSON.parse(req.body)
      { status: 200, headers: { 'Content-Type' => 'application/json' }, body: { messages: [{ id: "wamid.#{sent.size}" }] }.to_json }
    end
    Redis::Alfred.delete("omni:tb:ws:#{account.id}")
    Redis::Alfred.delete('omni:tb:num:pn-store-1')
    Redis::Alfred.with { |conn| conn.keys('*omni:store:cap:*').each { |key| conn.del(key.delete_prefix('alfred:')) } }
  end

  def whatsapp_channel(workspace, number, pn_id)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    created = Channel::Whatsapp.create!(
      account: workspace, phone_number: number, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => pn_id, 'business_account_id' => "waba-#{pn_id}",
                         'app_secret' => 'sec' }
    )
    created.update_columns(
      phone_number_health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN' },
      phone_number_health_checked_at: Time.current, message_templates: templates
    )
    created
  end

  def template(name, category, text, language: 'en_US')
    { 'name' => name, 'language' => language, 'category' => category, 'status' => 'APPROVED',
      'components' => [{ 'type' => 'BODY', 'text' => text }] }
  end

  def templates
    [template('order_update', 'UTILITY', 'Hi {{1}}, order {{2}}'),
     template('order_update', 'UTILITY', 'مرحبا {{1}}، طلب {{2}}', language: 'ar'),
     template('cart_reminder', 'MARKETING', 'Hi {{1}}, your cart waits'),
     template('order_offer', 'MARKETING', 'Hi {{1}}, order {{2}}, use this code')]
  end

  def channel_config(workspace, whatsapp, tag)
    inbox = Inbox.create!(account: workspace, name: "WA #{tag}", channel: whatsapp)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  def switch_on(workspace, on: true)
    setting = Omni::WorkspaceSetting.find_or_create_by!(account: workspace)
    setting.update!(store_events_enabled: on, campaign_default_country: 'EG')
  end

  def connection(platform, workspace: account, secret: "secret-#{platform}")
    Omni::StoreConnection.create!(account: workspace, name: "Shop #{platform}", platform: platform, secret: secret)
  end

  def rule(type, workspace: account, config: cfg, **attrs)
    cart = type == 'abandoned_cart'
    Omni::StoreEventRule.create!(
      { account: workspace, event_type: type, enabled: true, channel_config: config, template_language: 'en_US',
        template_name: cart ? 'cart_reminder' : 'order_update',
        variables: cart ? %w[customer_name] : %w[customer_name order_number] }.merge(attrs)
    )
  end

  def consent!(number, workspace: account)
    Omni::MarketingConsent.create!(account: workspace, phone_hmac: Omni::PhoneHmac.for_phone(number), category: 'MARKETING',
                                   source: 'checkout', given_at: 1.day.ago)
  end

  def url(store, query = '') = "/api/omni/v1/webhooks/stores/#{store.token}#{query}"

  def b64(secret, raw) = Base64.strict_encode64(OpenSSL::HMAC.digest('SHA256', secret, raw))

  def post_raw(store, raw, headers, query: '')
    post url(store, query), params: raw, headers: { 'Content-Type' => 'application/json' }.merge(headers)
  end

  def generic(store, body, secret: store.secret, stamp: Time.now.to_i)
    raw = body.to_json
    signature = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, "#{stamp}.#{raw}")}"
    post_raw(store, raw, { 'X-Omni-Timestamp' => stamp.to_s, 'X-Omni-Signature' => signature })
  end

  def order_body(type, id: '5001', customer_phone: phone, **extra)
    { type: type, order_id: id, order_number: "##{id}", total: '120.50', currency: 'SAR',
      customer: { phone: customer_phone, name: 'Mona Test', email: 'mona@example.test' } }.merge(extra)
  end

  def cart_body(id: 'c-1', customer_phone: phone, **extra)
    { type: 'abandoned_cart', cart_id: id, total: '40', currency: 'SAR', items: [{ name: 'Mug', quantity: 2 }],
      customer: { phone: customer_phone, name: 'Mona Test' } }.merge(extra)
  end

  # Twice: the second round runs the sends the first one queued.
  def sending_jobs = [Omni::StoreMessageJob, Omni::CampaignDispatchJob]

  def work
    2.times { perform_enqueued_jobs(only: [Omni::StoreEventJob, *sending_jobs]) }
  end

  # The events are worked on; their messages stay queued.
  def queue_only = perform_enqueued_jobs(only: Omni::StoreEventJob)

  def send_queued = perform_enqueued_jobs(only: sending_jobs)

  def last_event = Omni::StoreEvent.order(:id).last

  def admin_headers
    token = OmniJwtTestHelper.build_token('sub' => 'sub-store-adm', 'email' => 'store.adm@demo.local', 'name' => 'Store Admin',
                                          'omni_roles' => ['omni_admin'])
    headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
    previous = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = account.id.to_s
    get '/api/omni/v1/me', headers: headers
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = previous
    headers
  end

  describe 'the address' do
    let(:store) { connection('generic') }

    it 'stores an event once and sends the approved template once' do
      rule('order_placed')
      2.times { generic(store, order_body('order_placed')) }
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['stored']).to be(false)
      work

      expect(Omni::StoreEvent.count).to eq(1)
      expect(sent.size).to eq(1)
      expect(sent.first.dig('template', 'name')).to eq('order_update')
      expect(sent.first['to']).to eq('201200005555')
      expect(sent.first.dig('template', 'components', 0, 'parameters').pluck('text')).to eq(['Mona Test', '#5001'])
    end

    it 'refuses a wrong signature, an old request, an unknown address and an oversized body' do
      generic(store, order_body('order_placed'), secret: 'wrong')
      expect(response).to have_http_status(:unauthorized)
      generic(store, order_body('order_placed'), stamp: 10.minutes.ago.to_i)
      expect(response).to have_http_status(:unauthorized)
      post '/api/omni/v1/webhooks/stores/nothing', params: '{}', headers: { 'Content-Type' => 'application/json' }
      expect(response).to have_http_status(:not_found)
      generic(store, order_body('order_placed', note: 'x' * 1_100_000))
      expect(response).to have_http_status(:payload_too_large)
      expect(Omni::StoreEvent.count).to eq(0)
    end

    it 'stores nothing while the workspace switch is Off' do
      switch_on(account, on: false)
      generic(store, order_body('order_placed'))
      expect(response).to have_http_status(:ok)
      expect(Omni::StoreEvent.count).to eq(0)
      expect(Omni::SalesOrder.count).to eq(0)
    end

    it 'neither stores an event of a suspended company nor sends what was waiting' do
      rule('order_placed')
      generic(store, order_body('order_placed'))
      account.update!(status: :suspended)
      work
      expect(sent).to be_empty

      generic(store, order_body('order_shipped'))
      expect(response).to have_http_status(:ok)
      expect(Omni::StoreEvent.count).to eq(1)
    end

    it 'keeps an unknown type, ignored and without the customer' do
      generic(store, order_body('gift_wrapped'))
      expect(last_event).to have_attributes(status: 'ignored', reason: 'unknown_type', encrypted_payload: nil, phone_hmac: nil)
    end

    it 'keeps the personal data encrypted and deletes the event after 30 days' do
      rule('order_placed')
      generic(store, order_body('order_placed'))
      work
      recipient = last_event.recipient
      expect(last_event.encrypted_payload).not_to include('Mona', '1200005555')

      travel_to(31.days.from_now) { Omni::StoreEventSweepJob.new.tap { |job| job.queue_name = 'store_events' }.perform_now }
      expect(Omni::StoreEvent.count).to eq(0)
      expect(recipient.reload).to have_attributes(phone_e164: nil, encrypted_variables: nil)
    end

    it 'answers without doing the work, which runs below the queues of customer messages' do
      rule('order_placed')
      generic(store, order_body('order_placed'))
      expect([Omni::SalesOrder.count, Omni::Campaign.count, sent.size]).to eq([0, 0, 0])
      work
      expect(Omni::StoreEventJob.new.queue_name).to eq('store_events')
      expect(Omni::CampaignDispatchJob.new(Omni::Campaign.last.id).queue_name).to eq('store_events')
      expect(Omni::StoreMessageJob.new.queue_name).to eq('store_events')
      queues = YAML.safe_load(ERB.new(Rails.root.join('config/sidekiq.yml').read).result, permitted_classes: [Symbol],
                                                                                          aliases: true)[:queues]
      expect(queues.index('store_events')).to be > queues.index('low')
    end

    it 'costs the store endpoint the same few statements however many events are stored' do
      rule('order_placed')
      statements = lambda do |id|
        seen = []
        record = ->(*, payload) { seen << payload[:sql] unless %w[SCHEMA TRANSACTION].include?(payload[:name]) }
        ActiveSupport::Notifications.subscribed(record, 'sql.active_record') { generic(store, order_body('order_placed', id: id)) }
        seen
      end
      first = statements.call('1')
      (2..30).each { |n| statements.call(n.to_s) }
      expect(statements.call('31').size).to be <= first.size
    end

    it 'puts events of one rule in one campaign, and a second order of the same number in the next' do
      rule('order_placed')
      %w[1 2].each { |id| generic(store, order_body('order_placed', id: id, customer_phone: "+20120000000#{id}")) }
      generic(store, order_body('order_placed', id: '3', customer_phone: '+201200000001'))
      work
      expect(Omni::Campaign.order(:id).map { |c| c.recipients.count }).to eq([2, 1])
      expect(sent.size).to eq(3)
    end

    it 'sends one message for one order however the store words the repeat' do
      rule('order_placed')
      generic(store, order_body('order_placed'))
      work
      generic(store, order_body('order_placed', total: '121'))
      work
      expect(sent.size).to eq(1)
      expect(last_event).to have_attributes(status: 'skipped', reason: 'already_sent')
    end

    it 'gives the template link button each customer own value' do
      order_update = template('track', 'UTILITY', 'Order {{1}}')
      order_update['components'] << { 'type' => 'BUTTONS',
                                      'buttons' => [{ 'type' => 'URL', 'text' => 'Track', 'url' => 'https://t.example.test/{{1}}' }] }
      channel.update_columns(message_templates: templates + [order_update])
      rule('order_shipped', template_name: 'track', variables: %w[order_number], button_value: 'tracking_number')
      %w[1 2].each do |id|
        generic(store, order_body('order_shipped', id: id, customer_phone: "+20120000000#{id}", tracking_number: "TRK#{id}"))
      end
      work
      expect(sent.map { |body| body.dig('template', 'components').last.dig('parameters', 0, 'text') }).to eq(%w[TRK1 TRK2])
    end

    it 'drops a message that waited in the queue longer than the rule allows' do
      rule('order_placed', max_age_minutes: 60)
      generic(store, order_body('order_placed'))
      perform_enqueued_jobs(only: Omni::StoreEventJob)
      travel_to(2.hours.from_now) { send_queued }
      expect(sent).to be_empty
      expect(last_event).to have_attributes(status: 'skipped', reason: 'too_old')
    end

    it 'brings a local number to E.164 with the workspace country' do
      rule('order_placed')
      generic(store, order_body('order_placed', customer_phone: '01200005556'))
      work
      expect(sent.first['to']).to eq('201200005556')
    end
  end

  describe 'rules' do
    let(:store) { connection('generic') }

    def outcome(type = 'order_placed', **body)
      generic(store, order_body(type, **body))
      work
      last_event
    end

    it 'sends nothing when there is no rule or the rule is Off' do
      expect(outcome).to have_attributes(status: 'skipped', reason: 'rule_off')
      rule('order_shipped', enabled: false)
      expect(outcome('order_shipped')).to have_attributes(status: 'skipped', reason: 'rule_off')
      expect(sent).to be_empty
    end

    it 'sends a service message to somebody who opted out of marketing, but not to somebody who blocked us' do
      rule('order_placed')
      Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone(phone), source: 'keyword')
      Omni::CampaignCooldown.record!(account_id: account.id, reason_code: '131049', phone_hmac: Omni::PhoneHmac.for_phone(phone))
      outcome
      expect(sent.size).to eq(1)

      Omni::CampaignCooldown.record_block!(account_id: account.id, phone_hmac: Omni::PhoneHmac.for_phone('+201200009999'))
      event = outcome(id: '5002', customer_phone: '+201200009999')
      expect(sent.size).to eq(1)
      expect(event.recipient.error_code).to eq('cooldown')
    end

    it 'sends no order message to somebody who stopped every message (wa-3)' do
      rule('order_placed')
      Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone(phone), source: 'keyword', all_messages: true)

      event = outcome
      expect(sent).to be_empty
      expect(event.recipient.error_code).to eq('customer_opted_out')
    end

    it 'does not send an event that is too old' do
      rule('order_placed', max_age_minutes: 60)
      expect(outcome(occurred_at: 2.hours.ago.iso8601)).to have_attributes(status: 'skipped', reason: 'too_old')
    end

    it 'does not send "shipped" after "delivered"' do
      rule('order_shipped')
      rule('order_delivered')
      outcome('order_delivered')
      expect(outcome('order_shipped')).to have_attributes(status: 'skipped', reason: 'later_event')
      expect(sent.size).to eq(1)
    end

    it 'uses the template in the customer language when the channel has it' do
      rule('order_placed')
      outcome(language: 'ar-SA')
      expect(sent.first.dig('template', 'language', 'code')).to eq('ar')
    end

    it 'says why when a value the template needs is missing' do
      rule('order_placed', variables: %w[customer_name tracking_number])
      expect(outcome).to have_attributes(status: 'skipped', reason: 'missing_value')
    end

    it 'does not send when the template is no longer approved' do
      rule('order_placed')
      channel.update_columns(message_templates: [])
      expect(outcome).to have_attributes(status: 'skipped', reason: 'template_not_approved')
    end

    it 'refuses a marketing template for an order update, and a utility one for a cart' do
      order = Omni::StoreEventRule.new(account: account, event_type: 'order_placed', channel_config: cfg, enabled: true,
                                       template_name: 'order_offer', template_language: 'en_US',
                                       variables: %w[customer_name order_number])
      expect(order).not_to be_valid
      expect(order.errors.full_messages.join).to include('discount code', 'marketing')

      cart = Omni::StoreEventRule.new(account: account, event_type: 'abandoned_cart', channel_config: cfg, enabled: true,
                                      template_name: 'order_update', template_language: 'en_US',
                                      variables: %w[customer_name order_number])
      expect(cart).not_to be_valid
    end
  end

  describe 'abandoned cart' do
    let(:store) { connection('generic') }

    before { rule('abandoned_cart', wait_minutes: 60) }

    def abandon(**body)
      generic(store, cart_body(**body))
      perform_enqueued_jobs(only: Omni::StoreEventJob, at: Time.current)
      last_event
    end

    def later(minutes = 61)
      travel_to(minutes.minutes.from_now) { work }
    end

    it 'waits, then sends to somebody with a marketing consent' do
      consent!(phone)
      cart = abandon
      expect(cart).to have_attributes(status: 'waiting')
      expect(sent).to be_empty
      later
      expect(sent.map { |body| body.dig('template', 'name') }).to eq(['cart_reminder'])
    end

    it 'never sends without a recorded consent' do
      cart = abandon
      later
      expect(cart.reload).to have_attributes(status: 'skipped', reason: 'no_consent')
      expect(sent).to be_empty
    end

    it 'never sends to somebody who opted out' do
      consent!(phone)
      Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone(phone), source: 'keyword')
      cart = abandon
      later
      expect(sent).to be_empty
      expect(cart.reload.recipient.error_code).to eq('customer_opted_out')
    end

    it 'stops when an order of the same customer arrives' do
      consent!(phone)
      cart = abandon
      generic(store, order_body('order_placed'))
      work
      later
      expect(cart.reload).to have_attributes(status: 'skipped', reason: 'ordered')
      expect(sent).to be_empty
    end

    it 'does not remind about a cart whose order arrived first' do
      consent!(phone)
      generic(store, order_body('order_placed', cart_id: 'c-1'))
      work
      cart = abandon
      later
      expect(cart.reload.reason).to eq('ordered')
      expect(sent).to be_empty
    end

    it 'reminds once per cart, about its newest state' do
      consent!(phone)
      first = abandon
      abandon(total: '55')
      later
      abandon(total: '60')
      later
      expect(first.reload.reason).to eq('replaced')
      expect(last_event.reload.reason).to eq('already_sent')
      expect(sent.size).to eq(1)
    end

    it 'is stopped by the campaign frequency cap like any marketing message' do
      consent!(phone)
      Omni::WorkspaceSetting.find_by(account: account).update!(campaign_frequency_cap: 1)
      abandon
      later
      abandon(id: 'c-2')
      later
      expect(sent.size).to eq(1)
      expect(last_event.reload.recipient.error_code).to eq('frequency_cap')
    end
  end

  describe 'sales orders' do
    let(:store) { connection('generic') }

    it 'keeps one row per order through its events, linked to the contact' do
      contact = Contact.create!(account: account, name: 'Mona Test', phone_number: phone)
      %w[order_placed order_shipped order_cancelled].each { |type| generic(store, order_body(type)) }
      work
      expect(Omni::SalesOrder.where(account_id: account.id).count).to eq(1)
      expect(Omni::SalesOrder.last).to have_attributes(source_platform: 'generic', external_order_id: '5001',
                                                       status: 'cancelled', amount_cents: 12_050, currency: 'SAR',
                                                       contact_id: contact.id)
    end

    it 'reuses a row the sales API already made' do
      Omni::SalesOrder.create!(account: account, external_order_id: '5001', source_platform: 'api', status: 'paid',
                               currency: 'SAR', amount_cents: 100, ordered_at: 1.day.ago)
      generic(store, order_body('order_shipped'))
      work
      expect(Omni::SalesOrder.where(account_id: account.id).pluck(:source_platform, :status)).to eq([%w[api paid]])
    end

    it 'keeps two companies and two stores with the same order number apart' do
      other = Account.create!(name: 'Other Store WS')
      switch_on(other)
      second = connection('generic', workspace: account, secret: 'second')
      theirs = connection('generic', workspace: other, secret: 'theirs')
      [store, second, theirs].each_with_index do |shop, index|
        generic(shop, order_body('order_placed', customer_phone: "+20120000000#{index}"))
      end
      work
      expect(Omni::SalesOrder.where(account_id: account.id).pluck(:source_platform)).to contain_exactly('generic', "generic-#{second.id}")
      expect(Omni::SalesOrder.where(account_id: other.id).pluck(:source_platform)).to eq(['generic'])
      expect(Omni::StoreEvent.where(account_id: other.id).count).to eq(1)
    end

    it 'never lets one company signature open another store' do
      other = Account.create!(name: 'Other Store WS')
      theirs = connection('generic', workspace: other, secret: 'theirs')
      generic(theirs, order_body('order_placed'), secret: store.secret)
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe 'Shopify' do
    let(:store) { connection('shopify') }

    def shopify(topic, body, secret: store.secret, at: Time.current)
      raw = body.to_json
      post_raw(store, raw, { 'X-Shopify-Topic' => topic, 'X-Shopify-Hmac-Sha256' => b64(secret, raw),
                             'X-Shopify-Triggered-At' => at.utc.iso8601 })
    end

    let(:order) do
      { id: 900_100, name: '#1001', phone: phone, checkout_token: 'chk1', total_price: '75.00', currency: 'SAR',
        customer: { first_name: 'Mona', last_name: 'Test' }, line_items: [{ title: 'Mug', quantity: 1 }],
        updated_at: Time.current.iso8601 }
    end

    it 'checks the signature and the time' do
      shopify('orders/create', order, secret: 'wrong')
      expect(response).to have_http_status(:unauthorized)
      shopify('orders/create', order, at: 2.days.ago)
      expect(response).to have_http_status(:unauthorized)
    end

    it 'sends placed, shipped once for both of its topics, and delivered to the number of the order' do
      %w[order_placed order_shipped order_delivered].each { |type| rule(type) }
      shopify('orders/create', order)
      work
      shopify('fulfillments/create', { order_id: 900_100, name: '#1001.1', tracking_number: 'TRK1' })
      shopify('orders/fulfilled', order.merge(note: 'again'))
      work
      shopify('fulfillment_events/create', { order_id: 900_100, status: 'delivered', happened_at: Time.current.iso8601 })
      work

      expect(sent.size).to eq(3)
      expect(sent.map { |body| body['to'] }.uniq).to eq(['201200005555'])
      expect(Omni::SalesOrder.where(account_id: account.id).count).to eq(1)
    end

    # wa-8: the friend who gets the parcel never dealt with the shop.
    it 'writes to the buyer of a gift, not to the number on the parcel' do
      %w[order_placed order_shipped].each { |type| rule(type) }
      gift = order.except(:phone).merge(billing_address: { phone: phone }, shipping_address: { phone: '+201200007777', name: 'A Friend' })
      shopify('orders/create', gift)
      work
      shopify('fulfillments/create', { order_id: 900_100, name: '#1001.1', destination: { phone: '+201200007777', name: 'A Friend' } })
      work

      expect(sent.map { |body| body['to'] }).to eq(%w[201200005555 201200005555])
    end

    it 'uses the number on the parcel when the order has no other' do
      rule('order_shipped')
      shopify('fulfillments/create', { order_id: 900_200, name: '#1002.1', destination: { phone: phone, name: 'Mona Test' } })
      work

      expect(sent.map { |body| body['to'] }).to eq(['201200005555'])
      expect(last_event.data).not_to have_key('shipping_phone')
    end

    it 'maps a checkout to a cart and its order to the end of it' do
      shopify('checkouts/update', { token: 'chk1', phone: phone, abandoned_checkout_url: 'https://shop.example.test/c/1',
                                    updated_at: Time.current.iso8601 })
      expect(last_event).to have_attributes(event_type: 'abandoned_cart', cart_ref: 'chk1')
      expect(last_event.data['cart_link']).to eq('https://shop.example.test/c/1')
    end
  end

  describe 'WooCommerce' do
    let(:store) { connection('woocommerce') }
    let(:order) do
      { id: 41, number: '41', status: 'processing', currency: 'SAR', total: '10.00',
        billing: { phone: phone, first_name: 'Mona', last_name: 'Test' }, line_items: [{ name: 'Mug', quantity: 1 }] }
    end

    def woo(body, topic: 'order.updated', secret: store.secret)
      raw = body.to_json
      post_raw(store, raw, { 'X-WC-Webhook-Topic' => topic, 'X-WC-Webhook-Signature' => b64(secret, raw) })
    end

    it 'maps statuses, with the company mapping first' do
      woo(order)
      expect(last_event.event_type).to eq('order_placed')
      woo(order.merge(status: 'completed'))
      expect(last_event.event_type).to eq('order_shipped')
      store.update!(status_map: { 'completed' => 'order_delivered' })
      woo(order.merge(status: 'completed', total: '11.00'))
      expect(last_event.event_type).to eq('order_delivered')
      woo(order.merge(status: 'failed'))
      expect(last_event).to have_attributes(status: 'ignored')
    end

    it 'answers the unsigned ping and refuses a wrong signature' do
      post url(store), params: 'webhook_id=7', headers: { 'Content-Type' => 'application/x-www-form-urlencoded' }
      expect(response).to have_http_status(:ok)
      woo(order, secret: 'wrong')
      expect(response).to have_http_status(:unauthorized)
      expect(Omni::StoreEvent.count).to eq(0)
    end
  end

  describe 'Salla' do
    let(:store) { connection('salla') }

    def salla(event, data, secret: store.secret, at: Time.current)
      raw = { event: event, merchant: 1, created_at: at.iso8601, data: data }.to_json
      post_raw(store, raw, { 'X-Salla-Signature' => OpenSSL::HMAC.hexdigest('SHA256', secret, raw) })
    end

    let(:order) do
      { id: 700, reference_id: 2001, amounts: { total: { amount: 196, currency: 'SAR' } },
        customer: { first_name: 'Mona', last_name: 'Test', mobile: 1_200_005_555, mobile_code: '+20' } }
    end

    it 'reads an order, a status change and a cart' do
      salla('order.created', order)
      expect(last_event).to have_attributes(event_type: 'order_placed', order_ref: '700', order_number: '2001')
      expect(last_event.data).to include('phone' => '+201200005555', 'total' => 196)
      salla('order.status.updated', { id: 700, status: { slug: 'delivered' } })
      expect(last_event.event_type).to eq('order_delivered')
      salla('abandoned.cart', { id: 9, checkout_url: 'https://shop.example.test/c/9', total: { amount: 5, currency: 'SAR' },
                                customer: { mobile: '+201200005555' } })
      expect(last_event).to have_attributes(event_type: 'abandoned_cart', cart_ref: '9')
    end

    it 'refuses a wrong signature and an old event' do
      salla('order.created', order, secret: 'wrong')
      expect(response).to have_http_status(:unauthorized)
      salla('order.created', order, at: 3.days.ago)
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe 'Zid' do
    let(:store) { connection('zid') }

    def zid(event, body, secret: store.secret)
      auth = "Basic #{Base64.strict_encode64("fonex:#{secret}")}"
      post_raw(store, body.to_json, { 'Authorization' => auth }, query: "?event=#{event}")
    end

    it 'reads an order status and a cart, by the event named in the address' do
      zid('order.status.update', { id: 55, code: 'Z55', order_status: { code: 'indelivery' }, order_total: '30',
                                   currency_code: 'SAR', customer: { mobile: phone, name: 'Mona Test' } })
      expect(last_event).to have_attributes(event_type: 'order_shipped', order_ref: '55', order_number: 'Z55')
      zid('abandoned_cart.created', { id: 'z-cart', customer_mobile: phone, cart_total: 30, url: 'https://shop.example.test/z' })
      expect(last_event).to have_attributes(event_type: 'abandoned_cart', cart_ref: 'z-cart')
      zid('abandoned_cart.completed', { id: 'z-cart' })
      work
      expect(Omni::StoreEvent.find_by(cart_ref: 'z-cart', event_type: 'abandoned_cart').reason).to eq('ordered')
    end

    it 'refuses a wrong password' do
      zid('order.create', { id: 1 }, secret: 'wrong')
      expect(response).to have_http_status(:unauthorized)
    end
  end

  describe 'the Admin screen' do
    def admin_headers(role = 'admin')
      token = OmniJwtTestHelper.build_token('sub' => "sub-store-#{role}", 'email' => "store.#{role}@demo.local",
                                            'name' => 'Store Admin', 'omni_roles' => ["omni_#{role}"])
      { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
    end

    around do |example|
      previous = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
      ENV['OMNI_DEFAULT_WORKSPACE_ID'] = account.id.to_s
      example.run
    ensure
      ENV['OMNI_DEFAULT_WORKSPACE_ID'] = previous
    end

    before { get '/api/omni/v1/me', headers: admin_headers }

    it 'shows a secret once when we make it, and never the stored one' do
      post '/api/omni/v1/store-events/connections', params: { name: 'Shop', platform: 'generic' }, headers: admin_headers, as: :json
      secret = response.parsed_body['secret']
      expect(secret).to be_present
      get '/api/omni/v1/store-events', headers: admin_headers
      expect(response.body).not_to include(secret)

      post '/api/omni/v1/store-events/connections', params: { name: 'Sh', platform: 'shopify' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'sends nothing for a test event and lists what happened without personal data' do
      store = connection('generic')
      rule('order_placed')
      post '/api/omni/v1/store-events/test', params: { connection_id: store.id, event_type: 'order_placed' },
                                             headers: admin_headers, as: :json
      expect(response.parsed_body['event']).to include('status' => 'test', 'reason' => 'ready')
      generic(store, order_body('order_placed'))
      work
      get '/api/omni/v1/store-events/log', headers: admin_headers
      expect(response.parsed_body['events'].pluck('status')).to eq(%w[sent test])
      expect(response.body).not_to include('Mona', '1200005555', 'Hi ')
      expect(sent.size).to eq(1)
    end

    it 'keeps store sends out of the campaign list' do
      rule('order_placed')
      generic(connection('generic'), order_body('order_placed'))
      work
      get '/api/omni/v1/campaigns', headers: admin_headers
      expect(response.parsed_body['data']).to eq([])
    end

    it 'cannot touch another company store' do
      other = Account.create!(name: 'Other Store WS')
      theirs = connection('generic', workspace: other)
      patch "/api/omni/v1/store-events/connections/#{theirs.id}", params: { name: 'x' }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:not_found)
    end

    it 'is for Admins' do
      get '/api/omni/v1/store-events', headers: admin_headers('supervisor')
      expect(response).to have_http_status(:forbidden)
    end
  end

  describe 'quiet hours' do
    let(:zone) { ActiveSupport::TimeZone['Asia/Riyadh'] }
    let(:night) { zone.tomorrow.in_time_zone(zone) + 23.hours }
    let(:morning) { night + 9.hours }

    before do
      Omni::WorkspaceSetting.find_by!(account: account)
                            .update!(timezone: 'Asia/Riyadh', quiet_hours_enabled: true, quiet_hours_from: '22:00', quiet_hours_to: '08:00')
    end

    after { travel_back }

    it 'holds an order update until they end, then sends it once' do
      rule('order_shipped')
      travel_to(night)
      generic(connection('generic'), order_body('order_shipped'))
      work

      expect(sent).to be_empty
      expect(last_event).to have_attributes(status: 'waiting', reason: 'quiet_hours', due_at: morning)

      travel_to(morning + 1.minute)
      Omni::StoreEventJob.perform_now(last_event.id)
      Omni::StoreEventJob.perform_now(last_event.id)
      send_queued
      expect(sent.size).to eq(1)
      expect(last_event.reason).to be_nil
    end

    it 'does not lose a message whose time runs out while it waits' do
      rule('order_shipped', max_age_minutes: 120)
      travel_to(night)
      generic(connection('generic'), order_body('order_shipped'))
      work
      travel_to(morning + 1.minute)
      Omni::StoreEventJob.perform_now(last_event.id)
      send_queued

      expect(sent.size).to eq(1)
    end

    it 'never holds the order confirmation: the customer has just ordered and waits for it' do
      rule('order_placed')
      travel_to(night)
      generic(connection('generic'), order_body('order_placed'))
      work

      expect(sent.size).to eq(1)
    end

    it 'holds a cart reminder, and an order made meanwhile stops it' do
      rule('abandoned_cart', wait_minutes: 60)
      consent!(phone)
      store = connection('generic')
      travel_to(night - 90.minutes)
      generic(store, cart_body)
      queue_only
      expect(last_event).to have_attributes(status: 'waiting', due_at: morning)

      travel_to(night)
      generic(store, order_body('order_placed'))
      work
      expect(Omni::StoreEvent.find_by!(event_type: 'abandoned_cart')).to have_attributes(status: 'skipped', reason: 'ordered')
      expect(sent).to be_empty
    end

    it 'holds a message that was queued before they began, without asking again every second' do
      rule('order_shipped')
      travel_to(night - 2.hours)
      generic(connection('generic'), order_body('order_shipped'))
      queue_only
      travel_to(night)
      recipient = last_event.recipient

      expect { Omni::StoreMessageJob.perform_now(recipient.id) }
        .to have_enqueued_job(Omni::StoreMessageJob).with(recipient.id).at(morning)
      expect(sent).to be_empty
      expect(recipient.reload).to have_attributes(status: 'pending', attempts: 0)

      Omni::CampaignRecipient.update_all(updated_at: 1.hour.ago)
      channel.update_columns(phone_number_health_checked_at: morning)
      expect { Omni::CampaignWatchdogJob.perform_now }.not_to have_enqueued_job(Omni::CampaignDispatchJob)
      travel_to(morning)
      expect { Omni::CampaignWatchdogJob.perform_now }.to have_enqueued_job(Omni::CampaignDispatchJob)
    end

    describe 'a message that already waits when the hours change' do
      def setting = Omni::WorkspaceSetting.find_by!(account: account)

      # Held at 23:00 for 9 hours, although its rule gives it 2.
      before do
        rule('order_shipped', max_age_minutes: 120)
        travel_to(night)
        generic(connection('generic'), order_body('order_shipped'))
        queue_only
        expect(last_event).to have_attributes(status: 'waiting', reason: 'quiet_hours', due_at: morning)
        travel_to(night + 6.hours)
      end

      { 'turned off' => { quiet_hours_enabled: false }, 'shortened' => { quiet_hours_to: '04:00' },
        'in another time zone' => { timezone: 'Asia/Tokyo' } }.each do |change, values|
        it "goes at once when they are #{change}" do
          expect { setting.update!(values) }.to have_enqueued_job(Omni::QuietHoursChangedJob).with(account.id)
          Omni::QuietHoursChangedJob.perform_now(account.id)
          work

          expect(sent.size).to eq(1)
          expect(last_event.reason).to be_nil
        end
      end

      it 'waits longer when they are made longer, and other companies are left alone' do
        setting.update!(quiet_hours_to: '10:00')
        Omni::QuietHoursChangedJob.perform_now(account.id)
        queue_only

        expect(sent).to be_empty
        expect(last_event).to have_attributes(status: 'waiting', due_at: morning + 2.hours)
        expect { Omni::QuietHoursChangedJob.perform_now(account.id + 1) }.not_to have_enqueued_job(Omni::StoreEventJob)
      end

      it 'still grows old in the time it is not held' do
        setting.update!(quiet_hours_enabled: false)
        travel_to(night + 6.hours)
        last_event.release_hold!
        travel_to(night + 9.hours)
        Omni::StoreEventJob.perform_now(last_event.id)

        expect(last_event).to have_attributes(status: 'skipped', reason: 'too_old')
      end
    end

    it 'does not send a cart reminder before its own wait is over when they are turned off' do
      rule('abandoned_cart', wait_minutes: 180)
      consent!(phone)
      travel_to(night - 2.hours)
      generic(connection('generic'), cart_body)
      queue_only
      expect(last_event).to have_attributes(status: 'waiting', due_at: morning)

      Omni::WorkspaceSetting.find_by!(account: account).update!(quiet_hours_enabled: false)
      # Saved twice in a row: the second time changes nothing.
      2.times { Omni::QuietHoursChangedJob.perform_now(account.id) }
      3.times { Omni::StoreEventJob.perform_now(last_event.id) }
      expect(last_event).to have_attributes(status: 'waiting', reason: nil, due_at: night + 1.hour)

      travel_to(night + 61.minutes)
      Omni::StoreEventJob.perform_now(last_event.id)
      send_queued
      expect(sent.size).to eq(1)
    end

    it 'wakes a message that was held in the queue, not as an old one' do
      rule('order_shipped', max_age_minutes: 120)
      travel_to(night - 30.minutes - 1.hour)
      generic(connection('generic'), order_body('order_shipped'))
      queue_only
      travel_to(night)
      Omni::StoreMessageJob.perform_now(last_event.recipient_id)
      travel_to(night + 5.hours)
      Omni::WorkspaceSetting.find_by!(account: account).update!(quiet_hours_enabled: false)

      expect { Omni::QuietHoursChangedJob.perform_now(account.id) }
        .to have_enqueued_job(Omni::StoreMessageJob).with(last_event.recipient_id)
      Omni::StoreMessageJob.perform_now(last_event.recipient_id)
      expect(sent.size).to eq(1)
    end

    it 'plans a held message in the queue again only when the end of the hours moves' do
      rule('order_shipped')
      travel_to(night - 2.hours)
      generic(connection('generic'), order_body('order_shipped'))
      queue_only
      travel_to(night)
      id = last_event.recipient_id
      ask = proc { Omni::StoreMessageJob.perform_now(id) }

      expect(&ask).to have_enqueued_job(Omni::StoreMessageJob).with(id).at(morning).once
      expect { 3.times(&ask) }.not_to have_enqueued_job(Omni::StoreMessageJob)
      Omni::WorkspaceSetting.find_by!(account: account).update!(quiet_hours_to: '10:00')
      expect { 2.times(&ask) }.to have_enqueued_job(Omni::StoreMessageJob).with(id).at(morning + 2.hours).once

      travel_to(morning + 2.hours)
      ask.call
      expect(sent.size).to eq(1)
    end

    it 'sends at once again when an Admin turns them off' do
      rule('order_shipped')
      Omni::WorkspaceSetting.find_by!(account: account).update!(quiet_hours_enabled: false)
      travel_to(night)
      generic(connection('generic'), order_body('order_shipped'))
      work

      expect(sent.size).to eq(1)
    end
  end

  describe 'review findings' do
    let(:store) { connection('generic') }

    def order(type = 'order_placed', **body)
      generic(store, order_body(type, **body))
      last_event
    end

    def outcome_of(event) = [event.reload.status, event.reason]

    def button_template(url)
      tracked = template('track', 'UTILITY', 'Order {{1}}')
      tracked['components'] << { 'type' => 'BUTTONS', 'buttons' => [{ 'type' => 'URL', 'text' => 'Track', 'url' => url }] }
      channel.update_columns(message_templates: templates + [tracked])
      rule('order_shipped', template_name: 'track', variables: %w[order_number], button_value: 'tracking_link')
    end

    it 'M1: sends while every campaign slot is taken, and never joins the campaign line' do
      rule('order_placed')
      locks = (0..2).map { |i| Omni::CampaignDispatchLock.new("slot:#{i}") }
      locks.each(&:acquire)
      Redis::Alfred.delete(Omni::CampaignDispatchSlot::WAITING)
      order
      work
      expect(sent.size).to eq(1)
      expect(Redis::Alfred.with { |conn| conn.zcard(Omni::CampaignDispatchSlot::WAITING) }).to eq(0)
    ensure
      locks&.each(&:release)
    end

    { 'store_off' => -> { store.update!(enabled: false) },
      'rule_off' => -> { Omni::StoreEventRule.find_by!(account: account, event_type: 'order_placed').update!(enabled: false) },
      'switched_off' => -> { switch_on(account, on: false) } }.each do |reason, turn_off|
      it "M2: does not send a queued message once turned off (#{reason})" do
        rule('order_placed')
        event = order
        queue_only
        instance_exec(&turn_off)
        send_queued
        expect(sent).to be_empty
        expect(outcome_of(event)).to eq(['skipped', reason])
      end
    end

    it 'M2: shows the Admin how many messages wait and cancels them' do
      rule('order_placed')
      event = order
      queue_only
      headers = admin_headers
      get '/api/omni/v1/store-events', headers: headers
      expect(response.parsed_body['queued']).to eq(1)
      post '/api/omni/v1/store-events/cancel-queued', headers: headers
      queues = YAML.safe_load(ERB.new(Rails.root.join('config/sidekiq.yml').read).result, permitted_classes: [Symbol],
                                                                                          aliases: true)[:queues]
      expect(queues.index(Omni::StoreCancelJob.new.queue_name)).to be < queues.index('store_events')
      perform_enqueued_jobs(only: Omni::StoreCancelJob)
      send_queued
      expect(sent).to be_empty
      expect(outcome_of(event)).to eq(%w[skipped cancelled_by_admin])
    end

    it 'M4: sends only the part of a link that follows the template fixed part' do
      button_template('https://t.example.test/track/{{1}}')
      order('order_shipped', tracking_url: 'https://t.example.test/track/AB12')
      work
      expect(sent.first.dig('template', 'components').last.dig('parameters', 0, 'text')).to eq('AB12')

      other = order('order_shipped', id: '2', customer_phone: '+201200000002', tracking_url: 'https://elsewhere.example.test/AB13')
      work
      expect(sent.size).to eq(1)
      expect(outcome_of(other)).to eq(%w[skipped link_mismatch])
    end

    it 'S1: stops at the daily cap of one phone and of one workspace' do
      rule('order_placed')
      stub_const('Omni::StoreEvents::Limits::PHONE_DAILY', 2)
      third = %w[1 2 3].map { |id| order(id: id) }.last
      work
      expect(sent.size).to eq(2)
      expect(outcome_of(third)).to eq(%w[skipped phone_daily_cap])

      stub_const('Omni::StoreEvents::Limits::WORKSPACE_DAILY', 2)
      fourth = order(id: '4', customer_phone: '+201200000004')
      work
      expect(outcome_of(fourth)).to eq(%w[skipped daily_cap])
    end

    it 'S2: never sends a link a stranger typed into a name or an item' do
      rule('order_placed', variables: %w[customer_name items])
      order(customer: { phone: phone, name: "Mona http://bad.example.test/x www.bad.example wa.me/123 #{'a' * 100}" },
            items: [{ name: 'Mug 2.5cm see bad-site.com/win', quantity: 1 }])
      work
      texts = sent.first.dig('template', 'components', 0, 'parameters').pluck('text')
      expect(texts.join(' ')).not_to match(/http|www|wa\.me|bad-site/)
      expect(texts.first.length).to be <= 60
      expect(texts.last).to include('2.5cm')
    end

    it 'S3: a cancellation or a later stage drops the queued messages of earlier stages' do
      rule('order_placed')
      rule('order_cancelled')
      placed = order
      queue_only
      order('order_cancelled')
      queue_only
      send_queued
      expect(sent.size).to eq(1)
      expect(outcome_of(placed)).to eq(%w[skipped later_event])
    end

    it 'S4: stops a reminder even when the event it holds is stale' do
      rule('abandoned_cart', wait_minutes: 0)
      consent!(phone)
      generic(store, cart_body)
      stale = last_event
      queue_only
      Omni::StoreEvents::CartStop.stop!(stale, 'ordered')
      send_queued
      expect(sent).to be_empty
      expect(outcome_of(stale)).to eq(%w[skipped ordered])
    end

    it 'S5: normalises the phone before the event is stored' do
      expect(order(customer_phone: '01200005555').phone_hmac).to eq(Omni::PhoneHmac.for_phone(phone))
    end

    it 'S6: ignores a total that is not a sane number' do
      rule('order_placed', variables: %w[customer_name order_number])
      %w[Infinity 1e400 -5 NaN].each_with_index do |total, i|
        order(id: "t#{i}", total: total, customer_phone: "+20120000001#{i}")
      end
      work
      expect(sent.size).to eq(4)
      expect(Omni::SalesOrder.where(account_id: account.id).pluck(:amount_cents).uniq).to eq([0])
    end

    it 'S6: marks an event that keeps failing, and the sweep does not queue it again and again' do
      rule('order_placed')
      event = order
      allow(Omni::StoreEvents::OrderRecorder).to receive(:call).and_raise(ArgumentError)
      clear_enqueued_jobs
      sweep = -> { Omni::StoreEventSweepJob.new.tap { |job| job.queue_name = 'store_events' }.perform_now }
      travel_to(31.minutes.from_now) { 2.times { sweep.call } }
      expect(enqueued_jobs.count { |job| job['job_class'] == 'Omni::StoreEventJob' }).to eq(1)
      3.times { expect { Omni::StoreEventJob.perform_now(event.id) }.to raise_error(ArgumentError) }
      expect(outcome_of(event)).to eq(%w[failed error])
    end

    it 'S7: limits by the token alone, and not by the address all stores share' do
      key = lambda do |path, name = 'omni/webhooks/stores'|
        env = Rack::MockRequest.env_for(path, method: 'POST', 'REMOTE_ADDR' => '203.0.113.7')
        Rack::Attack.throttles[name].block.call(Rack::Attack::Request.new(env))
      end
      base = '/api/omni/v1/webhooks/stores/abc'
      expect([key.call("#{base}.json"), key.call("#{base}/"), key.call("#{base}/x")].uniq).to eq([key.call(base)])
      expect(key.call(base, 'req/ip')).to be_nil
      expect(key.call('/api/v1/accounts', 'req/ip')).to eq('203.0.113.7')
    end

    it 'S8: sends nothing to a contact blocked in the product' do
      rule('order_placed')
      Contact.create!(account: account, name: 'Blocked Test', phone_number: phone, blocked: true)
      event = order
      work
      expect(sent).to be_empty
      expect(event.reload.recipient.error_code).to eq('contact_blocked')
    end

    it 'S9: deletes old finished store campaigns and caps the campaigns of one phone' do
      rule('order_placed')
      stub_const('Omni::StoreEvents::Limits::CAMPAIGNS_PER_PHONE', 1)
      second = %w[1 2].map { |id| order(id: id) }.last
      work
      expect(Omni::Campaign.count).to eq(1)
      expect(outcome_of(second)).to eq(%w[skipped phone_daily_cap])
      travel_to(32.days.from_now) { Omni::StoreEventSweepJob.new.tap { |job| job.queue_name = 'store_events' }.perform_now }
      expect([Omni::Campaign.count, Omni::CampaignRecipient.count]).to eq([0, 0])
      names = %w[omni.campaigns omni.store_events].flat_map { |table| ActiveRecord::Base.connection.indexes(table).map(&:name) }
      expect(names).to include('idx_omni_campaigns_store_events_age', 'idx_omni_store_events_recipient')
    end

    it 'S10: turns a deleted store off at once and removes the rest in a job' do
      rule('order_placed')
      event = order
      queue_only
      headers = admin_headers
      delete "/api/omni/v1/store-events/connections/#{store.id}", headers: headers
      expect(response).to have_http_status(:ok)
      expect(store.reload.enabled).to be(false)
      expect(Omni::StoreEvent.exists?(event.id)).to be(true)
      get '/api/omni/v1/store-events', headers: headers
      expect(response.parsed_body['connections']).to eq([])
      work
      expect(sent).to be_empty
      perform_enqueued_jobs
      expect([Omni::StoreEvent.count, Omni::StoreConnection.count]).to eq([0, 0])
    end

    it 'renews the secret of a store, shown once, and keeps its address' do
      headers = admin_headers
      token = store.token
      post "/api/omni/v1/store-events/connections/#{store.id}/secret", headers: headers
      secret = response.parsed_body['secret']
      expect(secret).to be_present
      expect(store.reload).to have_attributes(secret: secret, token: token)

      given = connection('shopify')
      post "/api/omni/v1/store-events/connections/#{given.id}/secret", headers: headers
      expect(response.parsed_body['message']).to eq('secret_from_platform')
    end

    it 'answers every refusal with a code the screen can translate' do
      headers = admin_headers
      post '/api/omni/v1/store-events/connections', params: { name: 'x', platform: 'shopify' }, headers: headers, as: :json
      expect(response.parsed_body['message']).to eq('secret_required')
      post '/api/omni/v1/store-events/connections', params: { name: '', platform: 'generic' }, headers: headers, as: :json
      expect(response.parsed_body['message']).to eq('invalid')
      put '/api/omni/v1/store-events/rules/order_placed', headers: headers, as: :json,
                                                          params: { enabled: true, channel_config_id: cfg.id,
                                                                    template_name: 'order_offer', template_language: 'en_US',
                                                                    variables: %w[customer_name order_number] }
      expect(response.parsed_body['message']).to eq('template_needs_utility')
    end

    # wa-8: Meta wants permission before order updates too.
    it 'asks once where customers agree before an order rule is turned on' do
      headers = admin_headers
      save = lambda do |type, more = {}|
        cart = type == 'abandoned_cart'
        put "/api/omni/v1/store-events/rules/#{type}", headers: headers, as: :json, params: {
          enabled: true, channel_config_id: cfg.id, template_language: 'en_US', template_name: cart ? 'cart_reminder' : 'order_update',
          variables: cart ? %w[customer_name] : %w[customer_name order_number]
        }.merge(more)
        response.status == 200 ? 'saved' : response.parsed_body['message']
      end

      expect(save.call('abandoned_cart')).to eq('saved')
      expect(save.call('order_placed')).to eq('consent_statement_required')
      expect(save.call('order_placed', enabled: false)).to eq('saved')
      expect(save.call('order_placed', consent_statement: ' A box  in the checkout ')).to eq('saved')
      expect(save.call('order_shipped')).to eq('saved')

      get '/api/omni/v1/store-events', headers: headers
      expect(response.parsed_body['consent_statement']).to eq('A box in the checkout')
      row = Omni::AuditLog.find_by(account_id: account.id, action: 'store_events.consent_stated')
      expect(row).to have_attributes(actor_user_id: be_present, metadata: { 'statement' => 'A box in the checkout' })
    end

    it 'lets a rule that was On before go on without asking' do
      rule('order_placed')
      put '/api/omni/v1/store-events/rules/order_placed', params: { wait_minutes: 5 }, headers: admin_headers, as: :json
      expect(response).to have_http_status(:ok)
    end

    it 'refuses another workspace channel even on a rule that is Off' do
      other = Account.create!(name: 'Other Store WS')
      theirs = channel_config(other, whatsapp_channel(other, '+15550100009', 'pn-store-9'), 'store_9')
      record = Omni::StoreEventRule.new(account: account, event_type: 'order_placed', channel_config: theirs, enabled: false)
      expect(record).not_to be_valid
    end

    it 'counts the maximum age from the time of the event' do
      rule('order_placed', max_age_minutes: 60)
      event = order(occurred_at: 50.minutes.ago.iso8601)
      queue_only
      travel_to(20.minutes.from_now) { send_queued }
      expect(sent).to be_empty
      expect(outcome_of(event)).to eq(%w[skipped too_old])
    end

    it 'cancels what is queued before the migration is taken down' do
      rule('order_placed')
      order
      queue_only
      require Dir[File.expand_path('../../../../../db/migrate/*_create_omni_store_events.rb', __dir__)].first
      CreateOmniStoreEvents.new.send(:cancel_store_campaigns)
      expect(Omni::CampaignRecipient.pluck(:status)).to eq(['cancelled'])
      expect(Omni::Campaign.pluck(:status)).to eq(['cancelled'])
    end
  end

  describe 'M3: the time of the status, not of the last edit' do
    def woo(body)
      store = connection('woocommerce')
      store.update!(status_map: { 'sent-out' => 'order_shipped' })
      raw = body.to_json
      post_raw(store, raw, { 'X-WC-Webhook-Topic' => 'order.updated', 'X-WC-Webhook-Signature' => b64(store.secret, raw) })
      work
      last_event
    end

    def body(status, **dates)
      { id: 77, number: '77', status: status, total: '10', currency: 'SAR', billing: { phone: phone, first_name: 'Mona' },
        date_modified_gmt: Time.now.utc.strftime('%Y-%m-%dT%H:%M:%S') }.merge(dates)
    end

    def gmt(ago) = ago.ago.utc.strftime('%Y-%m-%dT%H:%M:%S')

    before { rule('order_shipped') }

    it 'does not send for an old completed order that was edited' do
      expect(woo(body('completed', date_created_gmt: gmt(90.days), date_completed_gmt: gmt(80.days))).reason).to eq('too_old')
      expect(sent).to be_empty
    end

    it 'refuses an old order whose status has no date, and sends a recent one' do
      expect(woo(body('sent-out', date_created_gmt: gmt(60.days))).reason).to eq('too_old')
      expect(woo(body('sent-out', date_created_gmt: gmt(2.days))).reason).to be_nil
      expect(sent.size).to eq(1)
    end

    it 'refuses an old Shopify order that was edited' do
      store = connection('shopify')
      rule('order_placed')
      raw = { id: 1, name: '#1', phone: phone, customer: { first_name: 'Mona' }, created_at: 60.days.ago.iso8601,
              updated_at: Time.current.iso8601 }.to_json
      post_raw(store, raw, { 'X-Shopify-Topic' => 'orders/create', 'X-Shopify-Hmac-Sha256' => b64(store.secret, raw) })
      work
      expect(last_event.reason).to eq('too_old')
    end

    it 'refuses an old Zid order that was edited' do
      store = connection('zid')
      raw = { id: 5, order_status: { code: 'indelivery' }, customer: { mobile: phone, name: 'Mona' },
              created_at: 60.days.ago.iso8601, updated_at: Time.current.iso8601 }.to_json
      post_raw(store, raw, { 'Authorization' => "Basic #{Base64.strict_encode64("fonex:#{store.secret}")}" },
               query: '?event=order.status.update')
      work
      expect(last_event.reason).to eq('too_old')
    end

    it 'refuses an old Salla order that was edited' do
      store = connection('salla')
      raw = { event: 'order.status.updated', created_at: Time.current.iso8601,
              data: { id: 9, date: { date: 60.days.ago.strftime('%Y-%m-%d %H:%M:%S') }, status: { slug: 'shipped' },
                      customer: { mobile: phone, first_name: 'Mona' } } }.to_json
      post_raw(store, raw, { 'X-Salla-Signature' => OpenSSL::HMAC.hexdigest('SHA256', store.secret, raw) })
      work
      expect(last_event.reason).to eq('too_old')
    end
  end
end
