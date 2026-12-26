# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A campaign page reads its numbers every five seconds; a million rows take half a second each time.
RSpec.describe Omni::CampaignCountersService do
  let(:account) { Account.create!(name: 'Counters') }
  let(:config) do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+15550107301', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => 'pn-count', 'business_account_id' => 'waba-count', 'app_secret' => 's' }
    )
    inbox = Inbox.create!(account: account, name: 'WA', channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'count', brand_label: 'count')
  end
  let(:campaign) { new_campaign }

  def new_campaign(**more)
    Omni::Campaign.create!(account: account, channel_config: config, inbox: config.inbox, name: 'Count', template_name: 'promo',
                           template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid,
                           status: 'running', **more)
  end

  def person!(status = 'sent', of: campaign, **more)
    Omni::CampaignRecipient.create!(campaign: of, account: account, phone_hmac: SecureRandom.hex(8), status: status, **more)
  end

  def seconds_kept
    Redis::Alfred.with { |conn| conn.ttl(described_class.kept_key(campaign, 'tally')) }
  end

  it 'counts a campaign of ordinary size each time' do
    person!
    expect(described_class.for_campaign(campaign)[:sent]).to eq(1)
    person!

    expect(described_class.for_campaign(campaign)[:sent]).to eq(2)
  end

  describe 'a big one' do
    before { stub_const('Omni::CampaignCountersService::BIG', 2) }

    it 'keeps its numbers for a few seconds, in the list and in the detail, but not across a change of its state' do
      2.times { person! }
      small = new_campaign
      expect(described_class.for_campaign(campaign)).to include(sent: 2, skipped: 0)
      person!
      person!(of: small)
      campaign.update!(skipped: { 'invalid' => 4 })

      both = described_class.for_campaigns(account_id: account.id, campaigns: [campaign, small])
      expect(both.transform_values { |counters| counters[:sent] }).to eq(campaign.id => 2, small.id => 1)
      expect(both[campaign.id][:skipped]).to eq(4)
      expect(seconds_kept).to be_between(1, 30)

      campaign.update!(status: 'completed', completed_at: Time.current)
      expect(described_class.for_campaign(campaign)[:sent]).to eq(3)
      expect(seconds_kept).to be_between(1, 30)
    end

    it 'keeps them for a day once the reports have long come in' do
      campaign.update!(status: 'completed', completed_at: 8.days.ago)
      2.times { person! }
      described_class.for_campaign(campaign)

      expect(seconds_kept).to be > 23.hours
    end

    it 'gives the list of people and the reasons the same numbers' do
      2.times { person!('failed', error_code: '131026') }
      person!('read')
      described_class.for_campaign(campaign)
      expect(Omni::CampaignSerializer.top_failure_reasons(campaign))
        .to eq([{ error_code: '131026', error_title: 'Unknown error', count: 2 }])
      person!('failed', error_code: '131026')

      expect(described_class.count(campaign)).to eq(3)
      expect(described_class.count(campaign, status: 'read')).to eq(1)
      expect(Omni::CampaignSerializer.top_failure_reasons(campaign).first[:count]).to eq(2)
    end
  end
end
