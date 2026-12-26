# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26, B5: the steps for a new message ran in an order that one Rails setting could turn round.
RSpec.describe Omni::MessageHooks do
  let(:account) { Account.create!(name: 'Acme Hooks') }
  let(:inbox) { Inbox.create!(account: account, name: 'API', channel: Channel::Api.create!(account: account)) }
  let(:conversation) do
    contact = Contact.create!(account: account, name: 'Demo Customer')
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
  end
  let(:ran) { [] }

  def message!(&prepare)
    message = conversation.messages.build(account: account, inbox: inbox, sender: conversation.contact, message_type: :incoming,
                                          content: 'Hi')
    prepare&.call(message)
    message.tap(&:save!)
  end

  def watch(message)
    allow(Omni::Sla).to receive(:on_message).and_wrap_original do |original, *args|
      ran << :sla_clock
      original.call(*args)
    end
    [*described_class::FIRST, :dispatch_create_events].each do |step|
      allow(message).to receive(step).and_wrap_original do |original, *args|
        ran << step
        original.call(*args)
      end
    end
  end

  it 'runs every step once, in the written order: ours, then Chatwoot, then the clock' do
    message! { |message| watch(message) }
    expect(ran).to eq([*described_class::FIRST, :dispatch_create_events, :sla_clock])
  end

  it 'records the campaign reply before the AI Agent is asked' do
    steps = described_class::FIRST
    expect(steps.index(:omni_attribute_campaign_reply)).to be < steps.index(:omni_voice_note_start)
    expect(steps.index(:omni_voice_note_start)).to be < steps.index(:omni_ai_request_run)
  end

  it 'goes on after a step that fails, and says so without the words of the customer' do
    allow(Rails.logger).to receive(:error)
    saved = message! do |message|
      watch(message)
      allow(message).to receive(:omni_answered_elsewhere).and_raise('Hi')
    end

    expect(saved).to be_persisted
    expect(ran).to include(:omni_ai_request_run, :dispatch_create_events, :sla_clock)
    expect(Rails.logger).to have_received(:error)
      .with("[Omni::MessageHooks] omni_answered_elsewhere failed message_id=#{saved.id} error=RuntimeError")
  end

  # Omni::Sla rescues for itself, and raises in tests so that a broken clock is seen.
  it 'does not hide an error of the SLA clock from the specs' do
    allow(Omni::Sla).to receive(:on_message).and_raise('broken clock')
    expect { message! }.to raise_error('broken clock')
  end

  it 'does nothing for a change of a message' do
    message = message!
    watch(message)
    message.update!(content: 'Hello')
    expect(ran).to be_empty
  end
end
