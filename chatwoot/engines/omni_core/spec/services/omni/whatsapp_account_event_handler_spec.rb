# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::WhatsappAccountEventHandler do
  let!(:account_a) { Account.create!(name: 'Event WS A') }
  let!(:account_b) { Account.create!(name: 'Event WS B') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
  end

  def create_wa_cfg(account, phone:, pn_id:, waba_id:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => waba_id, 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  let!(:cfg_a1) { create_wa_cfg(account_a, phone: '+201200002101', pn_id: 'pn-ev-1', waba_id: 'waba-ev-a', tag: 'ev_a1') }
  let!(:cfg_a2) { create_wa_cfg(account_a, phone: '+201200002102', pn_id: 'pn-ev-2', waba_id: 'waba-ev-a', tag: 'ev_a2') }
  let!(:cfg_b1) { create_wa_cfg(account_b, phone: '+201200002201', pn_id: 'pn-ev-3', waba_id: 'waba-ev-b', tag: 'ev_b1') }

  def create_campaign(cfg, template_name:, language: 'en_US', category: 'MARKETING', status: 'running')
    Omni::Campaign.create!(
      account: cfg.account, channel_config: cfg, inbox: cfg.inbox,
      name: "Camp #{template_name}", template_name: template_name, template_language: language,
      template_category: category, idempotency_key: SecureRandom.uuid, status: status
    )
  end

  it 're-syncs the WABA once for its channels and pauses matching running campaigns when a template is paused' do
    target = create_campaign(cfg_a1, template_name: 'flash_sale')
    sibling = create_campaign(cfg_a2, template_name: 'flash_sale')
    other_tpl = create_campaign(cfg_a1, template_name: 'order_update')
    other_waba = create_campaign(cfg_b1, template_name: 'flash_sale')

    expect do
      described_class.handle_change!(
        waba_id: 'waba-ev-a',
        change: {
          field: 'message_template_status_update',
          value: { event: 'PAUSED', message_template_name: 'flash_sale', message_template_language: 'en_US' }
        }
      )
    end.to have_enqueued_job(Omni::WhatsappTemplateSyncJob).with(cfg_a1.id).once

    expect(target.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')
    expect(sibling.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')
    expect(other_tpl.reload.status).to eq('running')
    expect(other_waba.reload.status).to eq('running')
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'campaign.auto_paused').count).to eq(2)
  end

  it 'handles template_category_update and message_template_quality_update' do
    util_camp = create_campaign(cfg_a1, template_name: 'receipt_v1', category: 'UTILITY')
    mkt_camp = create_campaign(cfg_a1, template_name: 'spring_offer', category: 'MARKETING')

    allow(Omni::WhatsappTemplateSyncJob).to receive(:perform_later)

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'template_category_update',
        value: { message_template_name: 'receipt_v1', message_template_language: 'en_US',
                 previous_category: 'UTILITY', new_category: 'MARKETING' }
      }
    )
    expect(util_camp.reload).to have_attributes(status: 'paused', pause_reason: 'template_not_approved')

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'message_template_quality_update',
        value: { message_template_name: 'spring_offer', message_template_language: 'en_US', new_quality_score: 'YELLOW' }
      }
    )
    expect(mkt_camp.reload.status).to eq('running')
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'whatsapp.template_quality_warning')).to exist

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'message_template_quality_update',
        value: { message_template_name: 'spring_offer', message_template_language: 'en_US', new_quality_score: 'RED' }
      }
    )
    expect(mkt_camp.reload).to have_attributes(status: 'paused', pause_reason: 'quality')
  end

  it 'ignores quality colour in phone_number_quality_update and uses HealthService instead' do
    camp = create_campaign(cfg_a1, template_name: 'promo_q')
    health_double = instance_double(Whatsapp::HealthService)
    allow(Whatsapp::HealthService).to receive(:new).and_return(health_double)
    allow(health_double).to receive(:sync_health_status!).and_return({ quality_rating: 'GREEN' })

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'phone_number_quality_update',
        value: { display_phone_number: '201200002101', event: 'FLAGGED', current_limit: 'TIER_2K', quality_rating: 'RED' }
      }
    )
    expect(camp.reload.status).to eq('running')

    allow(health_double).to receive(:sync_health_status!).and_return({ quality_rating: 'RED' })
    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'phone_number_quality_update',
        value: { display_phone_number: '201200002101', event: 'TIER_UPGRADE', current_limit: 'TIER_10K' }
      }
    )
    expect(camp.reload).to have_attributes(status: 'paused', pause_reason: 'quality')
  end

  it 'pauses all WABA running campaigns with account_restricted on account_update restriction or ban' do
    c1 = create_campaign(cfg_a1, template_name: 'promo_1')
    c2 = create_campaign(cfg_a2, template_name: 'promo_2')
    c_other = create_campaign(cfg_b1, template_name: 'promo_b')

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'account_update',
        value: { event: 'ACCOUNT_RESTRICTION', restriction_info: [{ restriction_type: 'RESTRICTED_BIZ_INITIATED_MESSAGING' }] }
      }
    )

    expect(c1.reload).to have_attributes(status: 'paused', pause_reason: 'account_restricted')
    expect(c2.reload).to have_attributes(status: 'paused', pause_reason: 'account_restricted')
    expect(c_other.reload.status).to eq('running')

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: { field: 'account_alerts', value: { alert_type: 'BILLING_ISSUE', alert_severity: 'CRITICAL' } }
    )
    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: { field: 'business_capability_update', value: { max_daily_conversation_per_phone: 2000 } }
    )
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'whatsapp.account_alert')).to exist
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'whatsapp.business_capability_updated')).to exist
  end

  it 'handles user_preferences stop and resume without overriding stronger opt-out sources' do
    phone = '+201200009911'
    phone_hmac = Omni::PhoneHmac.for_phone(phone)
    consent = Omni::MarketingConsent.create!(
      account: account_a, phone_hmac: phone_hmac, category: 'MARKETING',
      source: 'csv_upload', given_at: 1.day.ago
    )

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'user_preferences',
        value: { user_preferences: [{ wa_id: '201200009911', category: 'marketing_messages', value: 'stop' }] }
      }
    )

    opt_out = Omni::CampaignOptOut.find_by!(account_id: account_a.id, phone_hmac: phone_hmac)
    expect(opt_out.source).to eq('user_preferences')
    expect(consent.reload.withdrawn_at).to be_present

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'user_preferences',
        value: { user_preferences: [{ wa_id: '201200009911', category: 'marketing_messages', value: 'resume' }] }
      }
    )
    expect(Omni::CampaignOptOut.where(account_id: account_a.id, phone_hmac: phone_hmac)).not_to exist

    # Keyword opt-out must NOT be removed by user_preferences resume.
    Omni::CampaignOptOut.create!(account: account_a, phone_hmac: phone_hmac, source: 'keyword')
    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'user_preferences',
        value: { user_preferences: [{ wa_id: '201200009911', category: 'marketing_messages', value: 'resume' }] }
      }
    )
    expect(Omni::CampaignOptOut.find_by(account_id: account_a.id, phone_hmac: phone_hmac)&.source).to eq('keyword')
  end

  def violation(type = 'ADULT', time: nil)
    described_class.handle_change!(
      waba_id: 'waba-ev-a', time: time,
      change: { field: 'account_update', value: { event: 'ACCOUNT_VIOLATION', violation_info: { violation_type: type } } }
    )
  end

  def review(decision)
    described_class.handle_change!(waba_id: 'waba-ev-a', change: { field: 'account_review_update', value: { decision: decision } })
  end

  it 'ignores a redelivered violation after the admin resumed, but not a later one' do
    campaign = create_campaign(cfg_a1, template_name: 'flash_sale')
    violation(time: 1_700_000_000)
    expect(campaign.reload.status).to eq('paused')
    campaign.update!(status: 'running', pause_reason: nil)

    violation(time: 1_700_000_000)

    expect(campaign.reload.status).to eq('running')
    expect(alerts_of(account_a).count).to eq(1)

    violation(time: 1_700_000_600)

    expect(campaign.reload.pause_reason).to eq('policy_violation')
    expect(alerts_of(account_a).count).to eq(2)
  end

  it 'is not marked as heard when pausing failed, so the retry pauses' do
    campaign = create_campaign(cfg_a1, template_name: 'flash_sale')
    allow(Omni::CampaignOutcomeService).to receive(:pause_campaign!).and_raise(ActiveRecord::Deadlocked)
    expect { violation(time: 1_700_000_000) }.to raise_error(ActiveRecord::Deadlocked)
    allow(Omni::CampaignOutcomeService).to receive(:pause_campaign!).and_call_original

    violation(time: 1_700_000_000)

    expect(campaign.reload.pause_reason).to eq('policy_violation')
  end

  %w[PENDING DEFERRED].each do |decision|
    it "pauses open campaigns with one alert and no restriction while the review is #{decision}" do
      first = create_campaign(cfg_a1, template_name: 'flash_sale')
      second = create_campaign(cfg_a2, template_name: 'flash_sale', status: 'scheduled')

      review(decision)

      expect([first, second].map { |c| c.reload.pause_reason }).to eq(%w[account_review account_review])
      expect(cfg_a1.reload.restriction_reason).to be_nil
      expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.account_in_review'])
    end
  end

  it 'says nothing about a review of an account with no campaigns' do
    review('PENDING')

    expect(alerts_of(account_a)).to be_empty
    expect(cfg_a1.reload).to have_attributes(restriction_reason: nil, connection_status: 'connected')
  end

  it 'trusts an app-level verification only while every number has the same app secret' do
    Omni::WhatsappAppWebhook.verified!
    channel = cfg_a1.inbox.channel.reload
    expect(Omni::WhatsappAppWebhook.seen?(channel)).to be(true)

    Channel::Whatsapp.where(id: cfg_b1.inbox.channel_id)
                     .update_all("provider_config = jsonb_set(provider_config, '{app_secret}', '\"another\"')")

    expect(Omni::WhatsappAppWebhook.seen?(channel)).to be(false)
  end

  it 'forgets what it saw when the app or the business account changes' do
    Omni::WhatsappAppWebhook.verified!
    before = { 'app_secret' => 'sec', 'business_account_id' => '1', 'app_webhook_seen' => true }

    expect(Omni::WhatsappAppWebhook.carry_over(before, before.merge('api_key' => 'x'))).to include('app_webhook_seen')
    expect(Omni::WhatsappAppWebhook.carry_over(before, before.merge('business_account_id' => '2'))).not_to include('app_webhook_seen')
    expect(InstallationConfig.where(name: Omni::WhatsappAppWebhook::VERIFIED)).to exist
    expect(Omni::WhatsappAppWebhook.carry_over(before, before.merge('app_secret' => 'new'))).not_to include('app_webhook_seen')
    expect(InstallationConfig.where(name: Omni::WhatsappAppWebhook::VERIFIED)).not_to exist
  end

  def alerts_of(account) = Omni::AuditLog.where(account_id: account.id).alerts

  it 'pauses running and scheduled campaigns after a violation, without recording a restriction' do
    running = create_campaign(cfg_a1, template_name: 'flash_sale')
    scheduled = create_campaign(cfg_a2, template_name: 'flash_sale', status: 'scheduled')
    other = create_campaign(cfg_b1, template_name: 'flash_sale')

    violation

    expect([running, scheduled].map { |c| c.reload.pause_reason }).to eq(%w[policy_violation policy_violation])
    expect(other.reload.status).to eq('running')
    expect(Omni::CampaignSendGate.restriction_state(cfg_a1.reload)).to be_nil
    # cfg_a1 and cfg_a2 share the business account: one alert, not one per number or campaign.
    expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.policy_violation'])
    expect(alerts_of(account_a).first.metadata).to include('channel' => 'WA ev_a1')
    expect(alerts_of(account_b)).to be_empty
  end

  it 'holds Utility templates for a Utility violation' do
    utility = create_campaign(cfg_a1, template_name: 'receipt_v1', category: 'UTILITY')
    marketing = create_campaign(cfg_a1, template_name: 'flash_sale')

    violation('UTILITY_ABUSE')

    expect(utility.reload.pause_reason).to eq('utility_restricted')
    expect(marketing.reload.pause_reason).to eq('policy_violation')
    expect(cfg_a1.reload.utility_restricted_at).to be_present
  end

  # wa-12: the five events of Meta's page on template categories, in the form Meta sends them.
  describe 'abuse of utility templates' do
    let!(:utility) { create_campaign(cfg_a1, template_name: 'receipt_v1', category: 'UTILITY') }
    let!(:orders) { create_campaign(cfg_a1, template_name: 'order_v1', category: 'UTILITY').tap { |c| c.update!(origin: 'store_event') } }
    let!(:marketing) { create_campaign(cfg_a1, template_name: 'flash_sale') }

    def abuse(type, restriction = nil, ends: 3.days.from_now)
      info = { restriction_info: [{ restriction_type: restriction, expiration: ends.to_i }] } if restriction
      described_class.handle_change!(
        waba_id: 'waba-ev-a', time: 1_798_000_000,
        change: { field: 'account_update',
                  value: { event: 'ACCOUNT_RESTRICTION',
                           violation_info: { violation_type: "UTILITY_TEMPLATE_ABUSE#{type}" } }.merge(info || {}) }
      )
    end

    def blocked(category) = Omni::CampaignSendGate.restriction_state(cfg_a1.reload, category)&.slice(:reason, :active)

    { 'the limit' => %w[_RATE_LIMIT RATE_LIMITED_UTILITY_TEMPLATE_MESSAGING _RATE_LIMIT_RECOVERY],
      'the ban' => ['', 'RESTRICTED_UTILITY_TEMPLATES', '_UNBAN'] }.each do |name, (type, restriction, ending)|
      it "holds only utility templates during #{name}, and none after Meta lifts it" do
        abuse(type, restriction)

        expect(blocked('UTILITY')).to eq(reason: 'utility_restricted', active: true)
        expect(blocked('MARKETING')).to be_nil
        expect(cfg_a1.reload.utility_restricted_until).to be_within(1.minute).of(3.days.from_now)
        expect([utility, marketing].map { |c| c.reload.pause_reason }).to eq(['utility_restricted', nil])

        abuse(ending)

        expect(blocked('UTILITY')).to be_nil
        expect(cfg_a1.reload).to have_attributes(restriction_reason: nil, connection_status: 'connected')
        expect(marketing.reload.status).to eq('running')
        expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.account_restricted'])
      end
    end

    it 'does not take the warning of another business account for a repeated one' do
      other_account = create_wa_cfg(account_a, phone: '+201200002103', pn_id: 'pn-ev-9', waba_id: 'waba-ev-c', tag: 'ev_a9')
      abuse('')
      described_class.handle_change!(
        waba_id: 'waba-ev-c', time: 1_798_000_000,
        change: { field: 'account_update',
                  value: { event: 'ACCOUNT_RESTRICTION', violation_info: { violation_type: 'UTILITY_TEMPLATE_ABUSE' } } }
      )

      expect(alerts_of(account_a).pluck(:target_id)).to contain_exactly(cfg_a1.id.to_s, other_account.id.to_s)
    end

    it 'takes the plain warning as a warning: one alert, utility campaigns wait, orders and marketing go on' do
      2.times { abuse('') }

      expect([utility, orders, marketing].map { |c| c.reload.pause_reason }).to eq(['policy_violation', nil, nil])
      expect(blocked('UTILITY')).to be_nil
      expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.policy_violation'])
    end
  end

  it 'raises one restriction alert per workspace with no campaign open' do
    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: { field: 'account_update',
                value: { event: 'ACCOUNT_RESTRICTION', restriction_info: [{ restriction_type: 'RESTRICTED_BIZ_INITIATED_MESSAGING' }] } }
    )

    expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.account_restricted'])
  end

  it 'keeps one alert when a restriction pauses several campaigns' do
    create_campaign(cfg_a1, template_name: 'flash_sale')
    create_campaign(cfg_a2, template_name: 'flash_sale')

    described_class.handle_change!(waba_id: 'waba-ev-a', change: { field: 'account_update', value: { event: 'ACCOUNT_RESTRICTION' } })

    expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.account_restricted'])
  end

  it 'still shows the pause when a refused send is all that says the account is restricted' do
    campaign = create_campaign(cfg_a1, template_name: 'flash_sale')

    Omni::CampaignOutcomeService.pause_campaign!(campaign, 'account_restricted', error_code: '131031')

    expect(alerts_of(account_a).pluck(:action)).to eq(['campaign.auto_paused'])
  end

  it 'blocks and alerts when the account review is rejected, and not when approved' do
    described_class.handle_change!(waba_id: 'waba-ev-b', change: { field: 'account_review_update', value: { decision: 'APPROVED' } })
    expect(cfg_b1.reload.restriction_reason).to be_nil

    described_class.handle_change!(waba_id: 'waba-ev-a', change: { field: 'account_review_update', value: { decision: 'REJECTED' } })

    expect(cfg_a1.reload.restriction_reason).to eq('account_restricted')
    expect(alerts_of(account_a).pluck(:action)).to eq(['whatsapp.account_restricted'])
  end

  it 'notes that account events reach the app callback' do
    violation

    expect(Omni::WhatsappAppWebhook.seen?(cfg_a1.inbox.channel.reload)).to be(true)
    expect(Omni::WhatsappAppWebhook.seen?(cfg_b1.inbox.channel.reload)).to be(false)
  end

  it 'neither pauses nor warns when the account is reinstated' do
    campaign = create_campaign(cfg_a1, template_name: 'promo_back')

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: { field: 'account_update', value: { event: 'DISABLED_UPDATE', ban_info: { waba_ban_state: 'REINSTATE' } } }
    )

    expect(campaign.reload.status).to eq('running')
    expect(cfg_a1.reload.connection_status).not_to eq('warning')
  end

  it 'does not let an older resume remove a newer stop' do
    phone_hmac = Omni::PhoneHmac.for_phone('+201200009912')
    preference = lambda do |value, at|
      described_class.handle_change!(
        waba_id: 'waba-ev-a',
        change: { field: 'user_preferences',
                  value: { user_preferences: [{ wa_id: '201200009912', value: value, timestamp: at.to_i }] } }
      )
    end
    opt_outs = Omni::CampaignOptOut.where(account_id: account_a.id, phone_hmac: phone_hmac)

    preference.call('stop', 1.hour.ago)
    preference.call('resume', 2.hours.ago)
    expect(opt_outs).to exist

    preference.call('resume', 1.minute.ago)
    expect(opt_outs).not_to exist
  end

  it 'logs unknown WABA events without leaking payload content' do
    expect(Rails.logger).to receive(:warn).at_least(:once) do |msg|
      expect(msg).not_to include('secret-payload-value')
      expect(msg).not_to include('201200009999')
    end

    described_class.handle_change!(
      waba_id: 'unknown-waba-xyz',
      change: { field: 'account_update', value: { detail: 'secret-payload-value', phone: '201200009999' } }
    )
  end
end
