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

  it 're-syncs all WABA channels and pauses matching running campaigns when a template is paused' do
    target = create_campaign(cfg_a1, template_name: 'flash_sale')
    sibling = create_campaign(cfg_a2, template_name: 'flash_sale')
    other_tpl = create_campaign(cfg_a1, template_name: 'order_update')
    other_waba = create_campaign(cfg_b1, template_name: 'flash_sale')

    expect(Omni::WhatsappTemplateSyncJob).to receive(:perform_later).with(cfg_a1.id)
    expect(Omni::WhatsappTemplateSyncJob).to receive(:perform_later).with(cfg_a2.id)

    described_class.handle_change!(
      waba_id: 'waba-ev-a',
      change: {
        field: 'message_template_status_update',
        value: { event: 'PAUSED', message_template_name: 'flash_sale', message_template_language: 'en_US' }
      }
    )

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

  it 'logs unknown WABA events without leaking payload content and records Messenger page policy enforcement' do
    expect(Rails.logger).to receive(:warn).at_least(:once) do |msg|
      expect(msg).not_to include('secret-payload-value')
      expect(msg).not_to include('201200009999')
    end

    described_class.handle_change!(
      waba_id: 'unknown-waba-xyz',
      change: { field: 'account_update', value: { detail: 'secret-payload-value', phone: '201200009999' } }
    )

    page_channel = Channel::FacebookPage.create!(
      account: account_a, page_id: 'fb-page-policy-1', page_access_token: 'tok-p', user_access_token: 'tok-u'
    )
    page_inbox = Inbox.create!(account: account_a, name: 'FB Policy', channel: page_channel)
    page_cfg = Omni::ChannelConfig.create!(
      account: account_a, inbox: page_inbox, channel_kind: 'messenger',
      tag: 'fb_policy_1', external_account_id: 'fb-page-policy-1'
    )

    described_class.handle_page_policy_enforcement!(
      channel_config: page_cfg, event: { action: 'block', external_account_id: 'fb-page-policy-1' }
    )
    expect(Omni::AuditLog.where(account_id: account_a.id, action: 'meta.page_policy_enforcement')).to exist
  end
end
