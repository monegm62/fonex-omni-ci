# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignDispatcher do
  let!(:account) { Account.create!(name: 'Dispatch WS') }
  let!(:admin) { User.create!(email: 'disp.adm@demo.local', name: 'Disp Admin', password: 'Password123!') }
  let!(:channel) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    Channel::Whatsapp.create!(
      account: account, phone_number: '+201200005401', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'super-secret-tok', 'phone_number_id' => 'pn-disp-1',
                         'business_account_id' => 'waba-disp', 'app_secret' => 'sec' }
    )
  end
  let!(:inbox) { Inbox.create!(account: account, name: 'WA Disp', channel: channel) }
  let!(:cfg) do
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'disp_1', brand_label: 'disp_1')
  end
  let!(:campaign) do
    Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Disp Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      template_snapshot: { 'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}' }] },
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
  end

  before do
    channel.update_columns(
      phone_number_health: { 'messaging_limit_tier' => 'TIER_2K', 'quality_rating' => 'GREEN', 'business_portfolio_id' => 'pf-d' },
      phone_number_health_checked_at: Time.current,
      message_templates: [{ 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
                            'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}' }] }]
    )
    Redis::Alfred.delete("omni:campaign:#{campaign.id}:dispatch")
    Redis::Alfred.delete("omni:tb:ws:#{account.id}")
    Redis::Alfred.delete('omni:tb:num:pn-disp-1')
  end

  def add_recipient(phone, vars: ['SecretVar'])
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: phone,
      phone_hmac: Omni::PhoneHmac.for_phone(phone), status: 'pending', variables: vars
    )
  end

  it 'sends nothing to a contact blocked in the product' do
    Contact.create!(account: account, name: 'Blocked Test', phone_number: '+201200008099', blocked: true)
    blocked = add_recipient('+201200008099')
    request = stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-disp-1/messages\z})

    described_class.new(campaign.id).call

    expect(request).not_to have_been_requested
    expect(blocked.reload).to have_attributes(status: 'failed', error_code: 'contact_blocked')
    expect(campaign.reload.skipped).to include('blocked' => 1)
  end

  it 'prevents duplicate sends when two dispatchers run on one campaign' do
    phones = (1..10).map { |i| "+2012000080#{i.to_s.rjust(2, '0')}" }
    phones.each { |p| add_recipient(p) }

    sent_ids = []
    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-disp-1/messages\z})
      .to_return do |req|
        body = JSON.parse(req.body)
        sent_ids << body['biz_opaque_callback_data']
        { status: 200, headers: { 'Content-Type' => 'application/json' },
          body: { messages: [{ id: "wamid.#{body['biz_opaque_callback_data']}" }] }.to_json }
      end

    # Second dispatcher is rejected while the first holds the Redis campaign lock.
    holder = Omni::CampaignDispatchLock.new(campaign.id)
    expect(holder.acquire).to be(true)
    expect(described_class.new(campaign.id).call).to eq(:locked)
    expect(sent_ids).to be_empty
    holder.release

    # Even if two dispatchers invoke claim_batch sequentially, SKIP LOCKED claims each row once.
    d1 = described_class.new(campaign.id)
    d2 = described_class.new(campaign.id)
    d1.instance_variable_set(:@campaign, campaign)
    d2.instance_variable_set(:@campaign, campaign)
    c1 = d1.send(:claim_batch)
    c2 = d2.send(:claim_batch)
    expect(c1.size).to eq(10)
    expect(c2).to be_empty
    Omni::CampaignRecipient.where(id: c1.map(&:id)).update_all(status: 'pending', claimed_at: nil, attempts: 0)

    described_class.new(campaign.id).call
    expect(sent_ids.size).to eq(10)
    expect(sent_ids.uniq.size).to eq(10)
    expect(campaign.reload.status).to eq('completed')
  end

  it 'marks row unknown and never re-sends on timeout or 5xx, and logs no PII or token' do
    r1 = add_recipient('+201200008101', vars: ['TopSecretCustomer'])
    r2 = add_recipient('+201200008102', vars: ['OtherSecret'])
    logged = []
    allow(Rails.logger).to receive(:info) { |msg| logged << msg.to_s }
    allow(Rails.logger).to receive(:warn) { |msg| logged << msg.to_s }

    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-disp-1/messages\z})
      .to_timeout.then
      .to_return(status: 502, body: { error: { message: 'bad gateway' } }.to_json)

    described_class.new(campaign.id).call
    expect(r1.reload.status).to eq('unknown')
    expect(r2.reload.status).to eq('unknown')

    # Re-running dispatcher never re-sends unknown rows.
    described_class.new(campaign.id).call
    expect(WebMock).to have_requested(:post, %r{/pn-disp-1/messages\z}).twice
    joined = logged.join(' ')
    expect(joined).not_to include('201200008101', 'TopSecretCustomer', 'super-secret-tok')
  end

  it 'stops waiting messages when an opt-out arrives mid-campaign' do
    r1 = add_recipient('+201200008201')
    r2 = add_recipient('+201200008202')
    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-disp-1/messages\z})
      .to_return do |req|
        Omni::CampaignOptOut.create!(account: account, phone_hmac: Omni::PhoneHmac.for_phone('+201200008202'), source: 'keyword')
        id = JSON.parse(req.body)['biz_opaque_callback_data']
        { status: 200, headers: { 'Content-Type' => 'application/json' }, body: { messages: [{ id: "wamid.#{id}" }] }.to_json }
      end

    described_class.new(campaign.id).call
    expect(r1.reload.status).to eq('sent')
    expect(r2.reload).to have_attributes(status: 'failed', error_code: 'customer_opted_out')
    expect(WebMock).to have_requested(:post, %r{/pn-disp-1/messages\z}).once
  end

  it 'stops immediately when a ban or restriction event pauses the campaign mid-batch' do
    r1 = add_recipient('+201200008301')
    r2 = add_recipient('+201200008302')
    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-disp-1/messages\z})
      .to_return do |req|
        Omni::WhatsappAccountEventHandler.handle_change!(
          waba_id: 'waba-disp',
          change: { 'field' => 'account_update', 'value' => { 'event' => 'ACCOUNT_RESTRICTION' } }
        )
        id = JSON.parse(req.body)['biz_opaque_callback_data']
        { status: 200, headers: { 'Content-Type' => 'application/json' }, body: { messages: [{ id: "wamid.#{id}" }] }.to_json }
      end

    described_class.new(campaign.id).call
    expect(r1.reload.status).to eq('sent')
    expect(r2.reload.status).to eq('pending')
    expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'account_restricted')
    expect(WebMock).to have_requested(:post, %r{/pn-disp-1/messages\z}).once
  end

  describe 'quiet hours' do
    include ActiveSupport::Testing::TimeHelpers

    let(:zone) { ActiveSupport::TimeZone['Asia/Riyadh'] }
    let(:night) { zone.tomorrow.in_time_zone(zone) + 23.hours }

    before do
      Omni::WorkspaceSetting.create!(account: account, timezone: 'Asia/Riyadh', quiet_hours_enabled: true,
                                     quiet_hours_from: '22:00', quiet_hours_to: '08:00')
      stub_request(:post, %r{/pn-disp-1/messages\z})
        .to_return do
          { status: 200, headers: { 'Content-Type' => 'application/json' }, body: { messages: [{ id: SecureRandom.hex }] }.to_json }
        end
    end

    after { travel_back }

    it 'keeps the campaign running and its rows waiting, says until when, and sends each once afterwards' do
      rows = [add_recipient('+201200008401'), add_recipient('+201200008402')]
      travel_to(night)

      expect(described_class.new(campaign.id).call).to eq(:quiet)
      expect(rows.map { |row| row.reload.status }).to eq(%w[pending pending])
      expect(campaign.reload.status).to eq('running')
      counters = Omni::CampaignCountersService.for_campaign(campaign)
      expect(Omni::CampaignSerializer.campaign(campaign, counters: counters)[:quiet_until]).to eq((night + 9.hours).utc.iso8601)

      travel_to(night + 9.hours)
      expect(described_class.new(campaign.id).call).to eq(:completed)
      expect(WebMock).to have_requested(:post, %r{/pn-disp-1/messages\z}).twice
      expect(Omni::CampaignSerializer.campaign(campaign.reload, counters: counters)[:quiet_until]).to be_nil
    end

    it 'stops in the middle of a batch when they begin' do
      rows = [add_recipient('+201200008403'), add_recipient('+201200008404')]
      travel_to(night - 1.hour - 1.second)
      stub_request(:post, %r{/pn-disp-1/messages\z}).to_return do
        travel_to(night)
        { status: 200, headers: { 'Content-Type' => 'application/json' }, body: { messages: [{ id: 'wamid.q' }] }.to_json }
      end

      described_class.new(campaign.id).call

      expect(rows.map { |row| row.reload.status }).to eq(%w[sent pending])
    end
  end

  it 'keeps send rate within 10% of the limit using a fake clock with zero sleeping' do
    fake_now = 1_000.0
    clock = -> { fake_now }
    bucket = Omni::RedisTokenBucket.new(key: "omni:tb:test:#{SecureRandom.hex(4)}", rate: 10, capacity: 1, clock: clock)

    sent = 0
    100.times do
      allowed, _wait = bucket.take!
      sent += 1 if allowed
      fake_now += 0.05 # 5 seconds total across 100 ticks
    end
    # At 10/s over 5s with capacity 1, expected ~51 (within 10% of 50 = 45..55).
    expect(sent).to be_between(45, 55)
  end
end
