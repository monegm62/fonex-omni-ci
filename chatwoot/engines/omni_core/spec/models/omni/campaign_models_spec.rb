# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni campaign models, encryption, constraints, and tenant isolation' do
  let!(:account_a) { Account.create!(name: 'Campaign WS A') }
  let!(:account_b) { Account.create!(name: 'Campaign WS B') }
  let!(:user_a) { User.create!(name: 'Admin A', email: 'camp.admin.a@demo.local', password: 'Password123!') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def create_whatsapp_config(account, phone:, pn_id:, waba_id:, tag:)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: {
        'api_key' => 'demo-token', 'phone_number_id' => pn_id,
        'business_account_id' => waba_id, 'app_secret' => 'demo-secret'
      }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  let!(:channel_a) { create_whatsapp_config(account_a, phone: '+201200000101', pn_id: 'pn-a1', waba_id: 'waba-a', tag: 'wa_a1') }
  let!(:channel_b) { create_whatsapp_config(account_b, phone: '+201200000201', pn_id: 'pn-b1', waba_id: 'waba-b', tag: 'wa_b1') }

  def build_campaign(account: account_a, channel_config: channel_a, inbox: channel_a.inbox, key: SecureRandom.uuid)
    Omni::Campaign.new(
      account: account, channel_config: channel_config, inbox: inbox, creator: user_a,
      name: 'Seasonal Promo', template_name: 'promo_msg', template_language: 'en_US',
      template_category: 'MARKETING', parameter_format: 'positional', status: 'scheduled',
      idempotency_key: key
    )
  end

  describe Omni::Campaign do
    it 'validates enums, pause reasons including §4b additions, and prevents cross-account channels' do
      campaign = build_campaign
      expect(campaign).to be_valid
      campaign.save!

      %w[billing token_invalid account_restricted portfolio_pacing utility_restricted parameter_error].each do |reason|
        campaign.pause_reason = reason
        expect(campaign).to be_valid, "expected #{reason} to be valid"
      end

      campaign.pause_reason = 'invented_reason'
      expect(campaign).not_to be_valid

      dup = build_campaign(key: campaign.idempotency_key)
      expect(dup).not_to be_valid

      cross_account = build_campaign(account: account_a, channel_config: channel_b, inbox: channel_b.inbox)
      expect(cross_account).not_to be_valid
    end
  end

  describe Omni::CampaignRecipient do
    let!(:campaign_a) { build_campaign.tap(&:save!) }
    let!(:campaign_b) { build_campaign(account: account_b, channel_config: channel_b, inbox: channel_b.inbox).tap(&:save!) }

    it 'encrypts variables at rest with SecretBox and requires phone_hmac or bsuid_hmac' do
      recipient = described_class.create!(
        campaign: campaign_a, account: account_a,
        phone_e164: '+201200000001',
        phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'),
        variables: { '1' => 'SensitiveName', '2' => 'Order42' },
        status: 'pending'
      )

      raw = recipient.read_attribute(:encrypted_variables)
      expect(raw).to start_with('v1:')
      expect(raw).not_to include('SensitiveName')
      expect(recipient.reload.variables).to eq({ '1' => 'SensitiveName', '2' => 'Order42' })

      bsuid_only = described_class.new(
        campaign: campaign_a, account: account_a,
        bsuid_hmac: Omni::PhoneHmac.for_bsuid('EG.999000111'),
        status: 'held', message_status: 'held_for_quality_assessment'
      )
      expect(bsuid_only).to be_valid
      expect(bsuid_only.save!).to be(true)

      missing_identity = described_class.new(campaign: campaign_a, account: account_a, status: 'pending')
      expect(missing_identity).not_to be_valid

      cross_account = described_class.new(
        campaign: campaign_b, account: account_a,
        phone_hmac: Omni::PhoneHmac.for_phone('+201200000009'), status: 'pending'
      )
      expect(cross_account).not_to be_valid
    end

    it 'enforces uniqueness on wamid globally and phone_e164 per campaign' do
      described_class.create!(
        campaign: campaign_a, account: account_a,
        phone_e164: '+201200000001', phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'),
        wamid: 'wamid.unique.1', status: 'sent'
      )

      dup_phone = described_class.new(
        campaign: campaign_a, account: account_a,
        phone_e164: '+201200000001', phone_hmac: Omni::PhoneHmac.for_phone('+201200000001'),
        status: 'pending'
      )
      expect(dup_phone).not_to be_valid

      dup_wamid = described_class.new(
        campaign: campaign_b, account: account_b,
        phone_e164: '+201200000002', phone_hmac: Omni::PhoneHmac.for_phone('+201200000002'),
        wamid: 'wamid.unique.1', status: 'sent'
      )
      expect(dup_wamid).not_to be_valid
    end
  end

  describe Omni::CampaignAudienceUpload do
    it 'encrypts rows and preview at rest and blocks cross-account channel configs' do
      upload = described_class.create!(
        account: account_a, channel_config: channel_a, uploaded_by: user_a.id,
        file_name: 'list.csv', columns: %w[phone name],
        rows: [['+201200000001', Omni::PhoneHmac.for_phone('+201200000001'), ['Nadia']]],
        row_count: 1, valid_count: 1, skipped: {},
        first_row_preview: { 'phone_masked' => '+20 12 •••• 0001', 'values' => ['Nadia'] },
        expires_at: 24.hours.from_now
      )

      expect(upload.read_attribute(:encrypted_rows)).to start_with('v1:')
      expect(upload.read_attribute(:encrypted_rows)).not_to include('+201200000001')
      expect(upload.read_attribute(:encrypted_first_row_preview)).not_to include('Nadia')
      expect(upload.reload.rows.first[2]).to eq(['Nadia'])

      cross = described_class.new(
        account: account_a, channel_config: channel_b, file_name: 'x.csv', expires_at: 1.hour.from_now
      )
      expect(cross).not_to be_valid
    end
  end

  describe Omni::CampaignOptOut do
    it 'accepts phone_hmac or bsuid_hmac and all §4b sources with no raw phone column' do
      expect(described_class.column_names).not_to include('phone_e164', 'phone_number')

      %w[keyword button meta_131050 api user_preferences manual].each_with_index do |src, idx|
        rec = described_class.create!(
          account: account_a,
          phone_hmac: Omni::PhoneHmac.for_phone("+20120000100#{idx}"),
          source: src
        )
        expect(rec).to be_persisted
      end

      bsuid_out = described_class.create!(
        account: account_a,
        bsuid_hmac: Omni::PhoneHmac.for_bsuid('EG.555666777'),
        source: 'user_preferences'
      )
      expect(bsuid_out).to be_persisted

      empty = described_class.new(account: account_a, source: 'keyword')
      expect(empty).not_to be_valid
    end
  end

  describe Omni::MarketingConsent do
    it 'stores consent evidence without raw phone numbers and supports withdrawal' do
      expect(described_class.column_names).not_to include('phone_e164', 'phone_number')
      hmac = Omni::PhoneHmac.for_phone('+201200002001')
      consent = described_class.create!(
        account: account_a, phone_hmac: hmac, category: 'MARKETING',
        source: 'csv_upload', wording: 'Agreed via checkout checkbox',
        evidence_ref: 'ticket-100', given_at: Time.current, created_by: user_a.id
      )

      expect(described_class.for_account(account_a.id).active.where(phone_hmac: hmac)).to exist
      described_class.withdraw_for_phone!(account_id: account_a.id, phone_hmac: hmac)
      expect(consent.reload.withdrawn_at).to be_present
      expect(described_class.for_account(account_a.id).active.where(phone_hmac: hmac)).not_to exist
    end
  end

  describe Omni::WorkspaceSetting do
    it 'applies campaign defaults and validates bounds' do
      setting = described_class.create!(account: account_a)
      expect(setting.campaign_max_per_second).to eq(20)
      expect(setting.campaign_reply_attribution_hours).to eq(72)
      expect(setting.campaign_retention_days).to eq(30)
      expect(setting.campaign_default_country).to eq('EG')
      expect(setting.campaign_require_consent).to be(true)
      expect(setting.campaign_frequency_cap).to eq(2)
      expect(setting.campaign_frequency_cap_days).to eq(7)
      expect(setting.campaign_stop_keywords).to include('STOP', 'UNSUBSCRIBE', 'إلغاء', 'الغاء', 'إيقاف', 'ايقاف', 'stop')

      setting.campaign_max_per_second = 81
      expect(setting).not_to be_valid
      setting.campaign_max_per_second = 20
      setting.campaign_default_country = 'egy'
      expect(setting).not_to be_valid
    end
  end
end
