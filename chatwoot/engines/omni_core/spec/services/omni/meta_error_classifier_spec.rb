# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::MetaErrorClassifier do
  describe 'HTTP success and ambiguous outcomes' do
    it 'classifies 200 accepted as sent' do
      d = described_class.classify_http(http_status: 200, body: { 'messages' => [{ 'id' => 'wamid.1' }] })
      expect(d).to have_attributes(action: :sent, wamid: 'wamid.1', message_status: 'sent')
    end

    it 'classifies held_for_quality_assessment as held' do
      body = { 'messages' => [{ 'id' => 'wamid.2', 'message_status' => 'held_for_quality_assessment' }] }
      d = described_class.classify_http(http_status: 200, body: body)
      expect(d).to have_attributes(action: :held, wamid: 'wamid.2', message_status: 'held_for_quality_assessment')
    end

    it 'classifies timeout as unknown' do
      expect(described_class.classify_http(http_status: nil, body: nil, timed_out: true).action).to eq(:unknown)
    end

    it 'classifies 5xx as unknown' do
      expect(described_class.classify_http(http_status: 503, body: {}).action).to eq(:unknown)
    end
  end

  describe 'retryable codes' do
    %w[4 80007 130429].each do |code|
      it "classifies #{code} as retry_bucket" do
        d = described_class.classify_error_code(code, 'rate limit')
        expect(d).to have_attributes(action: :retry_bucket, error_code: code)
      end
    end

    it 'classifies 131056 as retry_recipient' do
      d = described_class.classify_error_code('131056', 'pair rate limit')
      expect(d).to have_attributes(action: :retry_recipient, error_code: '131056')
    end
  end

  describe 'immediate campaign pause codes' do
    {
      '131048' => ['spam_limit', false],
      '131031' => ['account_restricted', false],
      '368' => ['account_restricted', false],
      '131064' => ['utility_restricted', false],
      '131042' => ['billing', false],
      '190' => ['token_invalid', false],
      '132001' => ['template_not_approved', true],
      '132015' => ['template_not_approved', true],
      '132016' => ['template_not_approved', true],
      '132000' => ['parameter_error', false],
      '132012' => ['parameter_error', false],
      '132018' => ['parameter_error', false],
      '131063' => ['parameter_error', false],
      '131055' => ['template_not_approved', true],
      '134100' => ['template_not_approved', true],
      '134102' => ['marketing_api', true]
    }.each do |code, (reason, resync)|
      it "classifies #{code} as immediate pause #{reason}" do
        d = described_class.classify_error_code(code, 'Meta error')
        expect(d).to have_attributes(action: :pause, pause_reason: reason, resync_templates: resync, error_code: code)
      end
    end
  end

  describe 'recipient failure codes and side effects' do
    it 'classifies 131050 as failed with opt_out side effect' do
      expect(described_class.classify_error_code('131050')).to have_attributes(action: :failed, side_effect: :opt_out)
    end

    %w[131049 131066].each do |code|
      it "classifies #{code} as failed with cooldown_24h side effect" do
        expect(described_class.classify_error_code(code)).to have_attributes(action: :failed, side_effect: :cooldown_24h)
      end
    end

    it 'classifies 130403 as failed with block_suppress side effect' do
      expect(described_class.classify_error_code('130403')).to have_attributes(action: :failed, side_effect: :block_suppress)
    end

    %w[130472 131026 131047 100].each do |code|
      it "classifies #{code} as failed with no side effect" do
        expect(described_class.classify_error_code(code)).to have_attributes(action: :failed, side_effect: :none)
      end
    end

    it 'classifies 135000 as failed with streak_limit 5 (never immediate pause)' do
      expect(described_class.classify_error_code('135000')).to have_attributes(
        action: :failed, streak_limit: 5, error_code: '135000'
      )
    end

    it 'classifies unknown code as failed with streak_limit 20' do
      expect(described_class.classify_error_code('999123', 'call +201200001234')).to have_attributes(
        action: :failed, streak_limit: 20, unknown_code: true, error_title: 'call [redacted]'
      )
    end
  end

  describe 'Omni::CampaignOutcomeService streaks, side effects, and 130403 unblock' do
    let!(:account) { Account.create!(name: 'Outcome WS') }
    let!(:admin) { User.create!(email: 'out.adm@demo.local', name: 'Out Admin', password: 'Password123!') }
    let!(:channel) do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      Channel::Whatsapp.create!(
        account: account, phone_number: '+201200005301', provider: 'whatsapp_cloud',
        provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-oc-1', 'business_account_id' => 'waba-oc', 'app_secret' => 's' }
      )
    end
    let!(:inbox) { Inbox.create!(account: account, name: 'WA OC', channel: channel) }
    let!(:cfg) do
      Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'oc_1', brand_label: 'oc_1')
    end
    let!(:campaign) do
      Omni::Campaign.create!(
        account: account, channel_config: cfg, inbox: inbox, creator: admin, name: 'Streak Camp',
        template_name: 'promo', template_language: 'en_US', template_category: 'MARKETING',
        idempotency_key: SecureRandom.uuid, status: 'running'
      )
    end
    let!(:recipient) do
      Omni::CampaignRecipient.create!(
        campaign: campaign, account: account, phone_e164: '+201200006001',
        phone_hmac: Omni::PhoneHmac.for_phone('+201200006001'), status: 'sent', wamid: 'wamid.oc.1', sent_at: 1.minute.ago
      )
    end

    it 'pauses with parameter_error after 5 consecutive 135000 failures (not before)' do
      decision = described_class.classify_error_code('135000', 'generic')
      4.times { Omni::CampaignOutcomeService.apply_decision!(campaign: campaign, recipient: recipient, decision: decision) }
      expect(campaign.reload.status).to eq('running')
      Omni::CampaignOutcomeService.apply_decision!(campaign: campaign, recipient: recipient, decision: decision)
      expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'parameter_error')
    end

    it 'pauses with parameter_error after 20 consecutive identical unknown failures' do
      decision = described_class.classify_error_code('999888', 'weird')
      19.times { Omni::CampaignOutcomeService.apply_decision!(campaign: campaign, recipient: recipient, decision: decision) }
      expect(campaign.reload.status).to eq('running')
      Omni::CampaignOutcomeService.apply_decision!(campaign: campaign, recipient: recipient, decision: decision)
      expect(campaign.reload).to have_attributes(status: 'paused', pause_reason: 'parameter_error')
    end

    # wa-19: the company blocked this person, and may unblock them.
    it 'holds a blocked person for 30 days, or until they write' do
      Omni::CampaignStatusHandler.handle!(
        inbox: inbox, status: { 'id' => 'wamid.oc.1', 'status' => 'failed', 'errors' => [{ 'code' => 130_403, 'title' => 'Blocked' }] }
      )
      hmac = Omni::PhoneHmac.for_phone('+201200006001')
      expect([29.days, 31.days].map { |wait| Omni::CampaignCooldown.blocked?(account_id: account.id, phone_hmac: hmac, at: wait.from_now) })
        .to eq([true, false])

      contact = Contact.create!(account: account, name: 'Blocked Demo', phone_number: '+201200006001')
      ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: '201200006001')
      conv = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: ci)
      conv.messages.create!(account: account, inbox: inbox, sender: contact, message_type: :incoming, content: 'Hello again')

      expect(Omni::CampaignCooldown.blocked?(account_id: account.id, phone_hmac: hmac)).to be(false)
    end
  end
end
