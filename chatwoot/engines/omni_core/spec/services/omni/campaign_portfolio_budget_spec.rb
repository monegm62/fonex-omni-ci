# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignPortfolioBudget do
  include ActiveSupport::Testing::TimeHelpers

  let!(:account) { Account.create!(name: 'Portfolio WS') }
  let!(:admin) { User.create!(email: 'pf.adm@demo.local', name: 'PF Admin', password: 'Password123!') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def create_channel(phone:, pn_id:, tag:, tier:, portfolio_id: 'pf-shared')
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-pf', 'app_secret' => 's' }
    )
    ch.update_columns(
      message_templates: [{ 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED' }],
      phone_number_health: { 'messaging_limit_tier' => tier, 'quality_rating' => 'GREEN', 'business_portfolio_id' => portfolio_id },
      phone_number_health_checked_at: Time.current
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  it 'shares one portfolio budget across two campaigns on two numbers and counts direct templates without double counting' do
    cfg1 = create_channel(phone: '+201200005501', pn_id: 'pn-pf-1', tag: 'pf_1', tier: 'TIER_250')
    cfg2 = create_channel(phone: '+201200005502', pn_id: 'pn-pf-2', tag: 'pf_2', tier: 'TIER_250')

    camp1 = Omni::Campaign.create!(
      account: account, channel_config: cfg1, inbox: cfg1.inbox, creator: admin, name: 'C1',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    camp2 = Omni::Campaign.create!(
      account: account, channel_config: cfg2, inbox: cfg2.inbox, creator: admin, name: 'C2',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )

    249.times do |i|
      p = "+20120001#{i.to_s.rjust(4, '0')}"
      Omni::CampaignRecipient.create!(campaign: camp1, account: account, phone_e164: p,
                                      phone_hmac: Omni::PhoneHmac.for_phone(p), status: 'sent', sent_at: 2.hours.ago)
    end
    # Same person sent a direct template on number 2 -> still 249 unique contacts, leaving 1 slot.
    contact = Contact.create!(account: account, name: 'Dup Demo', phone_number: '+201200010000')
    ci = ContactInbox.create!(contact: contact, inbox: cfg2.inbox, source_id: '201200010000')
    conv = Conversation.create!(account: account, inbox: cfg2.inbox, contact: contact, contact_inbox: ci)
    conv.messages.create!(account: account, inbox: cfg2.inbox, sender: admin, message_type: :template,
                          content: 'Direct', created_at: 1.hour.ago)

    snap = described_class.for_channel(account_id: account.id, channel_config: cfg2)
    expect(snap).to have_attributes(limit: 250, used: 249, remaining: 1, fallback_used: false)

    r_ok = Omni::CampaignRecipient.create!(campaign: camp2, account: account, phone_e164: '+201200090001',
                                           phone_hmac: Omni::PhoneHmac.for_phone('+201200090001'), status: 'pending')
    r_stop = Omni::CampaignRecipient.create!(campaign: camp2, account: account, phone_e164: '+201200090002',
                                             phone_hmac: Omni::PhoneHmac.for_phone('+201200090002'), status: 'pending')

    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-pf-2/messages\z})
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                 body: { messages: [{ id: 'wamid.pf.1' }] }.to_json)

    Omni::CampaignDispatcher.new(camp2.id).call
    expect(r_ok.reload.status).to eq('sent')
    expect(r_stop.reload.status).to eq('pending')
    expect(camp2.reload).to have_attributes(status: 'paused', pause_reason: 'daily_limit')
  end

  describe 'what it reads again while a campaign runs' do
    let(:cfg) { create_channel(phone: '+201200005510', pn_id: 'pn-pf-10', tag: 'pf_10', tier: 'TIER_250', portfolio_id: 'pf-run') }
    let(:key) { 'omni:budget:pf-run' }
    let(:campaign) do
      Omni::Campaign.create!(account: account, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Running',
                             template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
                             idempotency_key: SecureRandom.uuid, status: 'running')
    end

    before { forget_redis }

    def forget_redis = Redis::Alfred.with { |conn| conn.keys('omni:budget:*').each { |name| conn.del(name) } }
    def budget = described_class.new(account_id: account.id, channel_config: cfg.reload)
    def used = budget.snapshot.used

    def tier!(name)
      channel = cfg.inbox.channel
      channel.update_columns(phone_number_health: channel.phone_number_health.merge('messaging_limit_tier' => name))
    end

    def sent!(person, at: Time.current)
      Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_hmac: person, status: 'sent', sent_at: at)
    end

    def direct_template!(phone)
      contact = Contact.create!(account: account, name: 'Direct', phone_number: phone)
      link = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: phone.delete('+'))
      conversation = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: link)
      conversation.messages.create!(account: account, inbox: cfg.inbox, sender: admin, message_type: :template, content: 'Direct')
    end

    def reads(&)
      seen = []
      ActiveSupport::Notifications.subscribed(->(*, payload) { seen << payload[:sql] }, 'sql.active_record', &)
      seen.grep(/FROM "(omni"\."campaign_recipients|messages)"/)
    end

    it 'reads no sends at all for a number without a limit' do
      tier!('TIER_UNLIMITED')
      sent!('p-1')

      expect(reads { expect(budget.seed!.reserve('p-2')).to be(true) }).to be_empty
      expect(budget.snapshot).to have_attributes(limit: nil, exhausted?: false)
    end

    it 'adds only what is new after the first time, a template sent from the inbox included' do
      %w[p-old p-older].each { |person| sent!(person, at: 5.hours.ago) }
      expect(used).to eq(2)
      Redis::Alfred.with { |conn| conn.zrem(key, 'p-old') } # would come back if the whole day were read again

      travel(61.seconds) do
        sent!('p-new')
        direct_template!('+201200090777')
        expect(used).to eq(3)
      end
    end

    it 'keeps a person for a day after the last message, not after the first' do
      sent!('p-twice', at: 23.hours.ago)
      sent!('p-other', at: 1.hour.ago) # keeps the set alive: an empty one is read again as a whole, which hides the fault
      expect(used).to eq(2)
      travel(2.minutes) do
        sent!('p-twice')
        expect(used).to eq(2)
      end
      travel(70.minutes) { expect(used).to eq(2) }
      travel(74.minutes) { expect(used).to eq(2) }
    end

    it 'counts the whole day again when Redis lost it, all of it or only the set' do
      249.times { |i| sent!("p-#{i}", at: 3.hours.ago) }
      expect(used).to eq(249)
      forget_redis
      expect(budget.reserve('one-more')).to be(true)
      expect(budget.reserve('too-many')).to be(false)

      Redis::Alfred.with { |conn| conn.del(key) }
      expect(used).to eq(249)
    end

    it 'counts what was sent while the number had no limit' do
      sent!('p-1')
      expect(used).to eq(1)
      travel(2.hours) do
        tier!('TIER_UNLIMITED')
        budget.reserve('p-2')
        sent!('p-2')
      end
      travel(4.hours) do
        tier!('TIER_250')
        expect(used).to eq(2)
      end
    end

    it 'counts a message whose answer was lost with a dead dispatcher, though it is marked minutes later' do
      sent!('p-1')
      expect(used).to eq(1)
      travel(7.minutes) { expect(used).to eq(1) }
      travel(9.minutes) do
        sent!('p-lost', at: 6.minutes.ago).update!(status: 'unknown')
        expect(used).to eq(2)
      end
    end
  end

  it 'falls back to 250 (never unlimited) when tier is unknown and records budget_fallback_used' do
    cfg = create_channel(phone: '+201200005503', pn_id: 'pn-pf-3', tag: 'pf_3', tier: 'TIER_UNKNOWN_NEW', portfolio_id: 'pf-unk')
    camp = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'Fallback Camp',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    250.times do |i|
      p = "+20120002#{i.to_s.rjust(4, '0')}"
      Omni::CampaignRecipient.create!(campaign: camp, account: account, phone_e164: p,
                                      phone_hmac: Omni::PhoneHmac.for_phone(p), status: 'sent', sent_at: 1.hour.ago)
    end
    pending = Omni::CampaignRecipient.create!(campaign: camp, account: account, phone_e164: '+201200090099',
                                              phone_hmac: Omni::PhoneHmac.for_phone('+201200090099'), status: 'pending')

    Omni::CampaignDispatcher.new(camp.id).call
    expect(pending.reload.status).to eq('pending')
    expect(camp.reload).to have_attributes(status: 'paused', pause_reason: 'daily_limit', budget_fallback_used: true)
    audit = Omni::AuditLog.where(account_id: account.id, action: 'campaign.auto_paused', target_id: camp.id).last
    expect(audit.metadata['unknown_limit_fallback']).to be(true)
  end

  it 'enforces 24h cooldown across campaigns after 131049 without auto-retrying' do
    cfg = create_channel(phone: '+201200005504', pn_id: 'pn-pf-4', tag: 'pf_4', tier: 'TIER_2K', portfolio_id: 'pf-cd')
    camp1 = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'CD 1',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    phone = '+201200090123'
    r1 = Omni::CampaignRecipient.create!(campaign: camp1, account: account, phone_e164: phone,
                                         phone_hmac: Omni::PhoneHmac.for_phone(phone), status: 'pending')

    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-pf-4/messages\z})
      .to_return(status: 400, headers: { 'Content-Type' => 'application/json' },
                 body: { error: { code: 131_049, message: 'Per-user marketing cap' } }.to_json)

    Omni::CampaignDispatcher.new(camp1.id).call
    expect(r1.reload).to have_attributes(status: 'failed', error_code: '131049')
    expect(WebMock).to have_requested(:post, %r{/pn-pf-4/messages\z}).once

    camp2 = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox, creator: admin, name: 'CD 2',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    r2 = Omni::CampaignRecipient.create!(campaign: camp2, account: account, phone_e164: phone,
                                         phone_hmac: Omni::PhoneHmac.for_phone(phone), status: 'pending')
    Omni::CampaignDispatcher.new(camp2.id).call
    expect(r2.reload).to have_attributes(status: 'failed', error_code: 'cooldown')
    expect(WebMock).to have_requested(:post, %r{/pn-pf-4/messages\z}).once
  end
end
