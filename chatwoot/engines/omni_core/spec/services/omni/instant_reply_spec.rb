# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26: Meta's instant reply counted as a person for the first reply, the SLA clock and the AI.
RSpec.describe Omni::PersonElsewhere, 'with an instant reply of Meta' do
  let(:account) { Account.create!(name: 'Acme Elsewhere') }
  let(:inbox) { Inbox.create!(account: account, name: 'API', channel: Channel::Api.create!(account: account)) }
  let(:conversation) do
    contact = Contact.create!(account: account, name: 'Demo Customer')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end
  let!(:asked) { message!(message_type: :incoming, sender: conversation.contact, content: 'Hi') }

  def message!(**attrs)
    conversation.messages.create!(account: account, inbox: inbox, **attrs)
  end

  def copy!(after)
    message!(message_type: :outgoing, content: 'Thanks for writing', content_attributes: { 'external_echo' => true, 'omni_meta_time' => 0 },
             created_at: asked.created_at + after)
  end

  it 'takes a copy one second after the customer for a machine, everywhere and from the first moment' do
    allow(Omni::Sla).to receive(:on_message) { |message| @clock_saw = Omni::MessageAuthor.kind(message) }
    copy = copy!(1.second)

    expect(@clock_saw).to eq('automatic')
    expect(Omni::MessageAuthor.kind(copy.reload)).to eq('automatic')
    expect(copy.content_attributes).to include('external_echo' => true, 'omni_automated' => true)
    expect(conversation.reload).to have_attributes(first_reply_created_at: nil, waiting_since: be_present)
    expect(described_class.holding?(conversation)).to be(false)
  end

  it 'takes a copy one minute after for a person' do
    copy = copy!(1.minute)

    expect(Omni::MessageAuthor.kind(copy.reload)).to eq('person')
    expect(conversation.reload).to have_attributes(first_reply_created_at: be_present, waiting_since: nil)
    expect(described_class.holding?(conversation)).to be(true)
  end
end
