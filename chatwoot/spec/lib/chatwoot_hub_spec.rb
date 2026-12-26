require 'rails_helper'

describe ChatwootHub do
  describe '.base_url' do
    it 'uses the static hub url' do
      expect(described_class::DEFAULT_BASE_URL).to eq('https://hub.2.chatwoot.com')
      expect(described_class.base_url).to eq('https://hub.2.chatwoot.com')
    end
  end

  it 'generates installation identifier' do
    installation_identifier = described_class.installation_identifier
    expect(installation_identifier).not_to be_nil
    expect(described_class.installation_identifier).to eq installation_identifier
  end

  # Fonex Omni never calls the outside hub, whatever the settings say (Omni::NoOutsideHub).
  describe 'calls to the outside hub' do
    before { allow(RestClient).to receive(:post) }

    [nil, 'true'].each do |telemetry_off|
      context "with DISABLE_TELEMETRY #{telemetry_off.inspect}" do
        around { |example| with_modified_env(DISABLE_TELEMETRY: telemetry_off) { example.run } }

        it 'asks for no version and sends no numbers' do
          expect(described_class.sync_with_hub).to be_nil
          expect(described_class.sync_with_hub(refresh_billing: true)).to be_nil
          expect(RestClient).not_to have_received(:post)
        end

        it 'does not register the installation' do
          expect(described_class.register_instance('test', 'test', 'test@example.com')).to be_nil
          expect(RestClient).not_to have_received(:post)
        end

        it 'sends no events' do
          expect(described_class.emit_event('sample_event', { 'sample_data' => 'sample_data' })).to be_nil
          expect(RestClient).not_to have_received(:post)
        end

        it 'sends no push notification through it' do
          expect(described_class.send_push({ token: 'device' })).to be_nil
          expect { described_class.send_push_with_response({ token: 'device' }) }.to raise_error(StandardError, /turned off/)
          expect(RestClient).not_to have_received(:post)
        end
      end
    end
  end
end
