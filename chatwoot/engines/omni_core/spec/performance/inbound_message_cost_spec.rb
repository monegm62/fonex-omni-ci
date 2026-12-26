# frozen_string_literal: true

require_relative '../omni_spec_helper'

# What one inbound customer message costs, through every job it starts. The limits are the counts of
# 2026-12-26: a change that needs more statements per message must say why.
RSpec.describe 'Cost of an inbound WhatsApp message', type: :job do
  let(:account) { create(:account) }
  let(:channel) do
    create(:channel_whatsapp, account: account, provider: 'whatsapp_cloud', sync_templates: false, validate_provider_config: false)
  end
  let(:customers) { 5 }
  # The same message id is taken only once, also in the next example.
  let(:run) { SecureRandom.hex(4) }

  before do
    Omni::WorkspaceSetting.create!(account: account)
    create(:inbox_member, inbox: channel.inbox, user: create(:user, account: account, role: :agent))
  end

  def payload(customer, turn)
    phone = format('1555%07d', customer)
    value = {
      metadata: { phone_number_id: channel.provider_config['phone_number_id'], display_phone_number: channel.phone_number.delete('+') },
      contacts: [{ profile: { name: "Customer #{customer}" }, wa_id: phone }],
      messages: [{ from: phone, id: "wamid.#{run}.#{customer}.#{turn}", type: 'text', timestamp: Time.current.to_i.to_s,
                   text: { body: "Is the blue one in stock? #{turn}" } }]
    }
    { phone_number: channel.phone_number, object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: value }] }] }.with_indifferent_access
  end

  # SQL statements per message; +turn+ 0 is the first message of a new customer.
  def statements_per_message(turn)
    count = 0
    counter = lambda do |*, event|
      count += 1 unless event[:cached] || event[:name] == 'SCHEMA' || event[:sql].match?(/\A(RELEASE )?SAVEPOINT/)
    end
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record') do
      perform_enqueued_jobs do
        customers.times { |customer| Webhooks::WhatsappEventsJob.perform_later(payload(customer, turn)) }
      end
    end
    count.to_f / customers
  end

  it 'stays within its number of SQL statements' do
    first = statements_per_message(0)
    statements_per_message(1)
    later = statements_per_message(2)
    puts "[INBOUND_COST] new customer #{first} SQL, next message #{later} SQL"

    expect(Message.incoming.where(account_id: account.id).count).to eq(customers * 3)
    expect(Conversation.where(account_id: account.id).count).to eq(customers)
    # Before batch 8: 115 and 55. The live list needs 5 and 3 of these: the conversation as it is now, who may open it now
    # (an event can wait while rights change), and its last message. In return no open list asks the server after an event.
    expect(first).to be <= 105
    expect(later).to be <= 53
  end

  it 'builds no webhook payload when the account has no webhook, and tells nobody that a contact was active' do
    expect_any_instance_of(Conversations::EventDataPresenter).not_to receive(:webhook_data)
    contacts = []
    allow(Rails.configuration.dispatcher).to receive(:dispatch).and_wrap_original do |original, name, *rest, **data|
      contacts << name if name == Events::Types::CONTACT_UPDATED
      original.call(name, *rest, **data)
    end

    statements_per_message(0)
    contacts.clear
    statements_per_message(1)

    expect(contacts).to be_empty
    expect(Contact.where(account_id: account.id).minimum(:last_activity_at)).to be > 1.minute.ago
  end

  it 'still sends the message to a webhook that asks for it' do
    create(:webhook, account: account, inbox: nil, url: 'https://hooks.example.test', subscriptions: ['message_created'])
    allow(WebhookJob).to receive(:perform_later)

    statements_per_message(0)

    expect(WebhookJob).to have_received(:perform_later)
      .with('https://hooks.example.test', hash_including(event: 'message_created'), :account_webhook, any_args).exactly(customers).times
  end
end
