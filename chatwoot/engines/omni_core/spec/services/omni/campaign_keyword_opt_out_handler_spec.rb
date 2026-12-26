# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignKeywordOptOutHandler do
  include ActiveSupport::Testing::TimeHelpers
  include ActiveJob::TestHelper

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

  it 'ignores other buttons' do
    receive_whatsapp(type: 'button', button: { text: 'Yes please', payload: 'yes' })

    expect(Omni::CampaignOptOut.for_account(account.id)).to be_empty
  end

  # A49: "إلغاء" to "Confirm the order?" is about the order.
  describe 'a choice we offered ourselves' do
    def offer(*titles, source_id: nil)
      conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Confirm the order?',
                                    source_id: source_id,
                                    content_attributes: { omni_flow_buttons: titles.map { |title| { title: title, payload: title } } })
    end

    it 'is not a stop, tapped or typed' do
      offer('تأكيد', 'إلغاء', source_id: 'wamid.offer')
      incoming('الغاء')
      incoming('One more question')
      receive_whatsapp(type: 'interactive', context: { id: 'wamid.offer' },
                       interactive: { type: 'button_reply', button_reply: { id: 'no', title: 'إلغاء' } })

      expect(Omni::CampaignOptOut.for_account(account.id)).to be_empty
    end

    it 'is a stop when the word can mean nothing else' do
      offer('STOP')
      incoming('STOP')
      expect(opt_out(source_hmac)&.source).to eq('keyword')
    end
  end

  # "إلغاء" also means "cancel my order": it is a stop only as an answer to an offer.
  describe 'an unclear word' do
    let(:bot) { Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop').agent_bot }
    let(:agent) { User.create!(name: 'Sales', email: 'unclear.sales@demo.local', password: 'Password123!') }
    let(:config) do
      Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'stop_cfg', brand_label: 'S')
    end

    around do |example|
      previous = ActiveJob::Base.queue_adapter
      ActiveJob::Base.queue_adapter = :test
      with_modified_env(OMNI_AI_ENABLED: 'true') { example.run }
    ensure
      ActiveJob::Base.queue_adapter = previous
    end

    def template_message(category, wamid:, at: Time.current)
      campaign = Omni::Campaign.create!(account: account, channel_config: config, inbox: inbox, name: wamid, template_name: 'order',
                                        template_language: 'ar', template_category: category, idempotency_key: wamid, status: 'running')
      Omni::CampaignRecipient.create!(campaign: campaign, account: account, phone_e164: '+201200006302', phone_hmac: source_hmac,
                                      status: 'delivered', wamid: wamid, sent_at: at)
    end

    def said(content,
             sender:)
      conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: content,
                                    sender: sender)
    end

    def tap_cancel(wamid) = receive_whatsapp(type: 'button', context: { id: wamid }, button: { text: 'إلغاء', payload: 'إلغاء' })
    def stopped? = Omni::CampaignOptOut.for_account(account.id).exists?

    it 'on an order template is no stop: a bot or a person gets it like any other message' do
      template_message('MARKETING', wamid: 'wamid.offer', at: 1.minute.ago)
      template_message('UTILITY', wamid: 'wamid.order', at: 1.hour.ago)

      expect { tap_cancel('wamid.order') }.to have_enqueued_job(Omni::AiReplyJob)
      expect(stopped?).to be(false)
      expect(Omni::StopConversationCloseJob).not_to have_been_enqueued
    end

    it 'typed after an order template is no stop either' do
      template_message('MARKETING', wamid: 'wamid.offer', at: 1.day.ago)
      template_message('UTILITY', wamid: 'wamid.order')
      incoming('الغاء')

      expect(stopped?).to be(false)
    end

    it 'as an answer to an offer is a stop, but the conversation never closes by itself' do
      template_message('UTILITY', wamid: 'wamid.order')
      template_message('MARKETING', wamid: 'wamid.offer', at: 1.day.ago)
      tap_cancel('wamid.offer')
      expect(opt_out(source_hmac)&.source).to eq('button')

      incoming('Stop all messages')
      Omni::StopConversationCloseJob.perform_now(inbox.conversations.last.id)
      expect(inbox.conversations.last).to be_open
    end

    it 'answers a bot or an agent who wrote within a day, unless a campaign came after them' do
      travel_to(23.hours.ago) { said('Shall I order it?', sender: bot) }
      incoming('إلغاء')
      travel_to(22.hours.ago) { said('Do you still want it?', sender: agent) }
      incoming('cancel')
      expect(stopped?).to be(false)

      template_message('MARKETING', wamid: 'wamid.later', at: 1.hour.ago)
      incoming('إلغاء')
      expect(stopped?).to be(true)
    end

    it 'means the offers again when that conversation is over a day old' do
      travel_to(25.hours.ago) { said('Shall I order it?', sender: bot) }
      incoming('إلغاء')

      expect(stopped?).to be(true)
    end
  end

  # wa-2: people ask in their own words.
  ['مش عايز رسايل تاني', 'الغاء الاشتراك', 'إيقاف العروض', 'لا أريد رسائل.', 'مش  عاوزة عروض', 'بلاش رسايل!',
   'please stop', 'Stop promotions', 'No more messages', 'UNSUBSCRIBE ME', 'Stop please', 'stop messaging me', 'unsubscribe please!',
   'وقف', 'وقفوا الرسايل', 'مش عايزين رسايل', 'متبعتوش رسايل تاني', 'بلاش رسائل لو سمحت', 'مش عايز اعلانات', 'وقف الاعلانات',
   'مش عاوزة إعلانات'].each do |words|
    it "takes the whole message \"#{words}\" as a stop" do
      incoming(words)

      expect(opt_out(source_hmac)&.source).to eq('keyword')
    end
  end

  it 'takes a stop phrase that comes with a product, whose text is not part of it' do
    incoming("مش عايز رسايل تاني\nProduct: Blue bag", content_attributes: { omni_referred_product: { question: 'مش عايز رسايل تاني' } })
    expect(opt_out(source_hmac)&.source).to eq('keyword')

    Omni::CampaignOptOut.delete_all
    incoming('مش عايز رسايل', content_attributes: { omni_referred_product: { question: 'بكام؟' } })
    expect(Omni::CampaignOptOut.for_account(account.id)).to be_empty
  end

  ['stop the order please', 'please stop by the shop at five', 'مش عايز رسايل تاني غير عن الطلب', 'الغاء الاشتراك بكام؟',
   'الغاء الطلب', 'no more messages from the courier yet?', 'وصلتني رسايل العروض', 'وقف الطلب', 'وقف بيا قدام المحل',
   'مش عايزين رسايل عن الطلب ده بس', 'stop please the delivery', 'متبعتوش الطلب تاني'].each do |words|
    it "leaves the sentence \"#{words}\" alone" do
      incoming(words)

      expect(Omni::CampaignOptOut.for_account(account.id)).to be_empty
    end
  end
end
