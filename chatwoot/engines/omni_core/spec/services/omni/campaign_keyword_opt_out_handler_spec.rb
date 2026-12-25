# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignKeywordOptOutHandler do
  let!(:account) { Account.create!(name: 'Stop WS') }

  # Declared before the channel: let! and before run in order.
  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end
  let!(:channel) do
    config = { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-stop', 'business_account_id' => 'waba-stop', 'app_secret' => 'sec' }
    Channel::Whatsapp.create!(account: account, phone_number: '+201200006301', provider: 'whatsapp_cloud', provider_config: config)
  end
  let!(:inbox) { Inbox.create!(account: account, name: 'WA Stop', channel: channel) }
  # The contact's phone differs from the WhatsApp number the customer writes from.
  let!(:contact) { Contact.create!(account: account, name: 'Stop Demo', phone_number: '+201200006399') }
  let!(:contact_inbox) { ContactInbox.create!(contact: contact, inbox: inbox, source_id: '201200006302') }
  let!(:conversation) do
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end
  let(:source_hmac) { Omni::PhoneHmac.for_phone('+201200006302') }
  let(:contact_hmac) { Omni::PhoneHmac.for_phone('+201200006399') }

  def incoming(content, content_attributes: {})
    conversation.messages.create!(account: account, inbox: inbox, sender: contact, message_type: :incoming,
                                  content: content, content_attributes: content_attributes)
  end

  def opt_out(hmac)
    Omni::CampaignOptOut.for_account(account.id).find_by(phone_hmac: hmac)
  end

  it 'records the WhatsApp number and the contact phone, and withdraws both consents' do
    consents = [source_hmac, contact_hmac].map do |hmac|
      Omni::MarketingConsent.create!(account: account, phone_hmac: hmac, category: 'MARKETING', source: 'web_form', given_at: 1.day.ago)
    end

    incoming('STOP')

    expect(opt_out(source_hmac)&.source).to eq('keyword')
    expect(opt_out(contact_hmac)&.source).to eq('keyword')
    expect(consents.map { |consent| consent.reload.withdrawn_at }).to all(be_present)
  end

  it 'raises a user_preferences opt-out to keyword, so a Meta resume cannot delete a typed stop' do
    Omni::CampaignOptOut.create!(account: account, phone_hmac: source_hmac, source: 'user_preferences')

    incoming('STOP')
    Omni::WhatsappUserPreferenceHandler.handle!(
      configs: [Omni::ChannelConfig.new(account_id: account.id)],
      value: { 'user_preferences' => [{ 'wa_id' => '201200006302', 'value' => 'resume' }] }
    )

    expect(opt_out(source_hmac)&.source).to eq('keyword')
  end

  it 'keeps the message and retries a stop that failed to save' do
    calls = 0
    allow(Omni::CampaignOptOut).to receive(:create!).and_wrap_original do |original, *args|
      (calls += 1) == 1 ? raise(ActiveRecord::ConnectionNotEstablished) : original.call(*args)
    end

    message = nil
    expect { message = incoming('STOP') }.to have_enqueued_job(Omni::CampaignOptOutRetryJob)
    expect(message).to be_persisted
    expect(opt_out(source_hmac)).to be_nil
    job = ActiveJob::Base.queue_adapter.enqueued_jobs.find { |entry| entry['job_class'] == 'Omni::CampaignOptOutRetryJob' }
    expect(job['arguments']).to eq([message.id])

    2.times { Omni::CampaignOptOutRetryJob.perform_now(message.id) }

    expect(opt_out(source_hmac)&.source).to eq('keyword')
    expect(Omni::CampaignOptOut.for_account(account.id).count).to eq(2)
    expect(Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'campaign_opt_out').count).to eq(1)
  end

  def receive_whatsapp(message)
    params = {
      entry: [{ changes: [{ field: 'messages', value: {
        contacts: [{ wa_id: '201200006302', profile: { name: 'Stop Demo' } }],
        messages: [{ from: '201200006302', id: "wamid.#{SecureRandom.hex(6)}" }.merge(message)]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: params).perform
  end

  it 'records source button for a template or interactive button that opts out' do
    receive_whatsapp(type: 'button', button: { text: 'إيقاف العروض', payload: 'promo-footer' })
    expect(opt_out(source_hmac)&.source).to eq('button')

    Omni::CampaignOptOut.delete_all
    receive_whatsapp(type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'STOP', title: 'No more' } })
    expect(opt_out(source_hmac)&.source).to eq('button')
  end

  it 'ignores other buttons, and a button label that is typed' do
    receive_whatsapp(type: 'button', button: { text: 'Yes please', payload: 'yes' })
    incoming('Stop promotions')

    expect(Omni::CampaignOptOut.for_account(account.id)).to be_empty
  end
end
