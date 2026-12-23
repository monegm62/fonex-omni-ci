# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Real threads, each on its own connection: row locks and foreign-key locks only show between committed transactions.
RSpec.describe Omni::CampaignReplyAttributionService do
  self.use_transactional_tests = false

  let!(:account) { Account.create!(name: 'Reply Race WS') }

  # Declared before the channel: let! and before run in the order they are written.
  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:teardown_webhooks) # this spec really destroys the channel
  end

  let!(:cfg) do
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200006101', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-race-1',
                         'business_account_id' => 'waba-race-1', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: 'WA Race', channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'race_1', brand_label: 'race_1')
  end
  let!(:contact) { Contact.create!(account: account, name: 'Race Buyer', phone_number: '+201200006001') }
  let!(:conversation) do
    contact_inbox = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200006001')
    Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: contact_inbox,
                         custom_attributes: { 'plan' => 'gold' })
  end

  after do
    perform_enqueued_jobs(only: [ActiveRecord::DestroyAssociationAsyncJob, ActiveStorage::PurgeJob]) do
      Omni::Campaign.where(account_id: account.id).delete_all # recipients go with them
      account.conversations.destroy_all
      account.contacts.destroy_all
      Omni::ChannelConfig.where(account_id: account.id).delete_all
      account.inboxes.destroy_all
      account.destroy!
    end
  end

  def incoming(text)
    conversation.messages.create!(account: account, inbox: cfg.inbox, sender: contact, message_type: :incoming, content: text)
  end

  # Created after the messages, so their create callbacks leave the claim to the threads.
  def create_recipient(wamid)
    campaign = Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox, name: wamid, template_name: 'promo_offer',
      template_language: 'en_US', template_category: 'MARKETING', parameter_format: 'positional',
      template_snapshot: { 'name' => 'promo_offer', 'components' => [{ 'type' => 'BODY', 'text' => 'Demo offer' }] },
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: '+201200006001',
      phone_hmac: Omni::PhoneHmac.for_phone('+201200006001'), wamid: wamid, status: 'delivered', sent_at: 1.hour.ago
    )
  end

  def attribute_together(messages)
    barrier = Concurrent::CyclicBarrier.new(2)
    results = Concurrent::Array.new
    errors = Concurrent::Array.new
    threads = messages.map do |message|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          fresh = Message.find(message.id)
          barrier.wait(5)
          results << described_class.handle!(fresh)
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)
    expect(errors).to be_empty
    results.compact
  end

  it 'claims one recipient once when two replies are attributed together' do
    messages = [incoming('First'), incoming('Second')]
    recipient = create_recipient('wamid.race.one')

    expect(attribute_together(messages).size).to eq(1)
    expect(Message.where(account_id: account.id, source_id: 'wamid.race.one').count).to eq(1)
    events = Omni::ConversationEvent.for_conversation(account.id, conversation.id).where(event_type: 'campaign_reply')
    expect(events.count).to eq(1)
    expect(recipient.reload.conversation_id).to eq(conversation.id)
  end

  it 'attributes two campaigns in one conversation together without a deadlock' do
    messages = [incoming('About the first'), incoming('About the second')]
    recipients = %w[wamid.race.a wamid.race.b].map { |wamid| create_recipient(wamid) }
    messages.zip(recipients).each do |message, recipient|
      message.update_columns(content_attributes: { 'in_reply_to_external_id' => recipient.wamid })
    end

    expect(attribute_together(messages).size).to eq(2)
    expect(conversation.reload.custom_attributes).to include('plan' => 'gold')
    expect(recipients.map(&:campaign_id)).to include(conversation.custom_attributes['campaign_id'])
  end

  it 'gives up on a busy recipient row and leaves the claim to the retry job' do
    recipient = create_recipient('wamid.race.busy')
    locked = Concurrent::Event.new
    release = Concurrent::Event.new
    holder = Thread.new do
      ActiveRecord::Base.connection_pool.with_connection do
        Omni::CampaignRecipient.transaction do
          Omni::CampaignRecipient.for_account(account.id).lock.find(recipient.id)
          locked.set
          release.wait(10)
        end
      end
    end
    locked.wait(5)

    message = nil
    expect { message = incoming('While busy') }.to have_enqueued_job(Omni::CampaignReplyRetryJob)
    expect(message).to be_persisted
    expect(recipient.reload.replied_at).to be_nil
  ensure
    release&.set
    holder&.join
  end
end
