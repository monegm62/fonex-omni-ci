# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Webhooks::WhatsappEventsJob do
  let(:account) { create(:account) }
  let(:channel) do
    create(:channel_whatsapp, account: account, provider: 'whatsapp_cloud', sync_templates: false, validate_provider_config: false)
  end
  let(:account_change) { { field: 'user_preferences', value: { user_preferences: [] } } }

  before do
    allow(Omni::WhatsappAccountEventHandler).to receive(:handle_change!).and_raise(ActiveRecord::Deadlocked)
  end

  def payload(*changes)
    { object: 'whatsapp_business_account', entry: [{ id: 'waba-retry', changes: changes }] }
  end

  it 'retries the job when an account event fails' do
    expect { described_class.perform_now(payload(account_change)) }.to have_enqueued_job(described_class)
  end

  it 'retries only the event when it travels with a message, which is processed once' do
    metadata = { phone_number_id: channel.provider_config['phone_number_id'], display_phone_number: channel.phone_number.delete('+') }
    service = instance_double(Whatsapp::IncomingMessageWhatsappCloudService, perform: nil)
    allow(Whatsapp::IncomingMessageWhatsappCloudService).to receive(:new).and_return(service)

    expect { described_class.perform_now(payload({ field: 'messages', value: { metadata: metadata } }, account_change)) }
      .to have_enqueued_job(described_class).with(
        hash_including(entry: [hash_including(changes: [hash_including(field: 'user_preferences')])])
      )
    expect(service).to have_received(:perform).once
  end
end
