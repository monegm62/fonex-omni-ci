# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A server with a private site publishes only its webhook paths: META_WEBHOOK_BASE_URL.
RSpec.describe Omni::MetaWebhookAddress do
  let(:site) { 'https://10.0.0.5' }
  let(:expected) { 'https://hooks.example.com/webhooks/whatsapp/+15550100088' }

  def with_addresses(meta, &) = with_modified_env(FRONTEND_URL: site, META_WEBHOOK_BASE_URL: meta, &)

  it 'is the webhook address when set, with or without a trailing slash' do
    ['https://hooks.example.com', 'https://hooks.example.com/'].each do |value|
      with_addresses(value) { expect(described_class.base).to eq('https://hooks.example.com') }
    end
  end

  it 'is the site address when unset or blank' do
    [nil, '', '  '].each do |value|
      with_addresses(value) do
        expect(described_class.base).to eq(site)
        expect(described_class.base('http://from.request')).to eq('http://from.request')
      end
    end
  end

  describe 'every place that builds or checks a WhatsApp callback' do
    let(:channel) do
      instance_double(Channel::Whatsapp, phone_number: '+15550100088',
                                         provider_config: { 'api_key' => 'demo', 'phone_number_id' => '1', 'business_account_id' => '2' })
    end

    around { |example| with_addresses('https://hooks.example.com/') { example.run } }

    it 'is what setup registers and what health expects' do
      expect(Whatsapp::WebhookSetupService.new(channel, '2', 'demo').send(:build_callback_url)).to eq(expected)
      expect(Whatsapp::HealthService.new(channel).send(:build_expected_webhook_url)).to eq(expected)
    end

    it 'is what the manual setup check looks for' do
      client = instance_double(Whatsapp::FacebookApiClient,
                               fetch_phone_number: { 'webhook_configuration' => { 'application' => expected } },
                               fetch_subscribed_apps: { 'data' => [{}] })
      allow(Whatsapp::FacebookApiClient).to receive(:new).and_return(client)

      expect(Whatsapp::ManualWebhookStatusService.new(channel).perform)
        .to include(callback_url: expected, callback_configured: true)
    end

    it 'is what the inbox shows' do
      number = Channel::Whatsapp.new(phone_number: '+15550100088')
      expect(Inbox.new(channel: number).callback_webhook_url).to eq(expected)
    end
  end
end
