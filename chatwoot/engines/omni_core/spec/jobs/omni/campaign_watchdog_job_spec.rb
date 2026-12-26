# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignWatchdogJob do
  let!(:account) { Account.create!(name: 'Watchdog WS') }
  let!(:admin) { User.create!(email: 'wd.adm@demo.local', name: 'WD Admin', password: 'Password123!') }
  let!(:channel) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    Channel::Whatsapp.create!(
      account: account, phone_number: '+201200005701', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-wd-1', 'business_account_id' => 'waba-wd', 'app_secret' => 's' }
    )
  end
  before do
    channel.update_columns(
      message_templates: [{ 'name' => 'promo', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED' }],
      phone_number_health_checked_at: Time.current
    )
  end

  let!(:inbox) { Inbox.create!(account: account, name: 'WA WD', channel: channel) }
  let!(:cfg) do
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'wd_1', brand_label: 'wd_1')
  end

  it 'marks stuck sending rows unknown, starts due scheduled, restarts dead dispatchers, and completes finished campaigns' do
    stuck_camp = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Stuck',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    stuck_row = Omni::CampaignRecipient.create!(
      campaign: stuck_camp, account: account, phone_e164: '+201200007001',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200007001'), status: 'sending', claimed_at: 10.minutes.ago
    )

    due_camp = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Due',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'scheduled', scheduled_at: 2.minutes.ago
    )
    Omni::CampaignRecipient.create!(
      campaign: due_camp, account: account, phone_e164: '+201200007002',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200007002'), status: 'pending'
    )

    dead_camp = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Dead',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
    Omni::CampaignRecipient.create!(
      campaign: dead_camp, account: account, phone_e164: '+201200007003',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200007003'), status: 'pending'
    )
    Redis::Alfred.delete("omni:campaign:#{dead_camp.id}:dispatch")

    expect(Omni::CampaignDispatchJob).to receive(:perform_later).with(due_camp.id).at_least(:once)
    expect(Omni::CampaignDispatchJob).to receive(:perform_later).with(dead_camp.id).once
    described_class.perform_now

    # Crash between send and saving response -> unknown, never pending again.
    expect(stuck_row.reload).to have_attributes(status: 'unknown', error_code: 'watchdog_timeout')
    expect(stuck_camp.reload.status).to eq('completed')
    expect(due_camp.reload.status).to eq('running')
    expect(Omni::CronSchedule.schedule_hash[Omni::CronSchedule::CAMPAIGN_WATCHDOG_JOB_NAME])
      .to include('cron' => '* * * * *', 'class' => 'Omni::CampaignWatchdogJob')
  end

  it 'does everything else first, whatever happens to the early stop' do
    due = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Due', template_name: 'promo', template_language: 'en_US',
      template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'scheduled', scheduled_at: 2.minutes.ago
    )
    seen = nil
    allow(Omni::CampaignEarlyStop).to receive(:check_all!) { seen = due.reload.status }
    described_class.perform_now

    # Started and, having nobody to write to, completed before the check.
    expect(seen).to eq('completed')
  end

  it 'auto-resumes a daily_limit campaign paused under fallback 250 when the real higher limit appears' do
    channel.update_columns(phone_number_health: { 'business_portfolio_id' => 'pf-wd-fb' })
    camp = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'AutoResume',
      template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
      idempotency_key: SecureRandom.uuid, status: 'paused', pause_reason: 'daily_limit', budget_fallback_used: true
    )
    250.times do |i|
      p = "+20120003#{i.to_s.rjust(4, '0')}"
      Omni::CampaignRecipient.create!(campaign: camp, account: account, phone_e164: p,
                                      phone_hmac: Omni::PhoneHmac.for_phone(p), status: 'sent', sent_at: 1.hour.ago)
    end
    Omni::CampaignRecipient.create!(campaign: camp, account: account, phone_e164: '+201200090888',
                                    phone_hmac: Omni::PhoneHmac.for_phone('+201200090888'), status: 'pending')

    # Still unknown tier -> still exhausted at 250 -> stays paused.
    allow(Omni::CampaignDispatchJob).to receive(:perform_later)
    described_class.perform_now
    expect(Omni::CampaignDispatchJob).not_to have_received(:perform_later)
    expect(camp.reload).to have_attributes(status: 'paused', pause_reason: 'daily_limit')

    # Real TIER_2K arrives -> watchdog automatically resumes without manual intervention.
    channel.update_columns(phone_number_health: { 'business_portfolio_id' => 'pf-wd-fb', 'messaging_limit_tier' => 'TIER_2K' })
    described_class.perform_now
    expect(Omni::CampaignDispatchJob).to have_received(:perform_later).with(camp.id).once
    expect(camp.reload).to have_attributes(status: 'running', pause_reason: nil, budget_fallback_used: false)
    audit = Omni::AuditLog.where(account_id: account.id, action: 'campaign.auto_resumed', target_id: camp.id).last
    expect(audit.metadata).to include('previous_fallback' => true, 'new_limit' => 2000)
  end
end
