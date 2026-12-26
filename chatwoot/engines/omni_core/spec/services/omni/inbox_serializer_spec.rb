# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::InboxSerializer do
  let(:account) { Account.create!(name: 'Acme Serializer Demo') }
  let(:inbox) do
    Inbox.create!(account: account, name: 'Acme Web', channel: Channel::Api.create!(account: account))
  end
  let(:contact) { Contact.create!(account: account, name: 'Demo_Visitor_One') }
  let(:conversation) do
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end
  let(:serializer) { described_class.new(account: account, user: User.new, role: 'agent') }

  def outgoing(**attrs)
    conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Hello', **attrs)
  end

  it "exposes the provider's reason for a failed message" do
    message = outgoing(status: :failed, external_error: '(#131030) Recipient not in allowed list')

    expect(serializer.serialize_message(message))
      .to include(status: 'failed', external_error: '(#131030) Recipient not in allowed list')
  end

  it 'has a null reason when the message did not fail' do
    expect(serializer.serialize_message(outgoing)).to include(external_error: nil)
  end

  # Review 2026-12-26, B2: the AI handover summary looked like a message the customer had read.
  it 'never gives a private message the mode of a sent one' do
    modes = [nil, 'whisper', 'note', 'handover_summary', 'something_new'].map do |kind|
      serializer.serialize_message(outgoing(private: true, content_attributes: { 'omni_kind' => kind }.compact))[:mode]
    end
    template = conversation.messages.create!(account: account, inbox: inbox, message_type: :template, private: true, content: 'Hi',
                                             content_attributes: { 'omni_kind' => 'note' })

    expect(modes).to eq(%w[whisper whisper note note note])
    expect(serializer.serialize_message(template)[:mode]).to eq('note')
    expect(serializer.serialize_message(outgoing)[:mode]).to eq('message')
  end

  it 'gives the open conversation the same contact initials as the list' do
    expect(serializer.serialize_detail(conversation)[:contact][:initials])
      .to eq(serializer.serialize_summary(conversation)[:contact][:initials])
      .and eq('D')
  end
end
