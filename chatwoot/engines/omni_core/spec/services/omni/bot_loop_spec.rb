# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A36: a supplier's automatic reply and our AI Agent would answer each other until the money runs out.
RSpec.describe 'Another automatic system writes to our bot' do
  include ActiveSupport::Testing::TimeHelpers

  let(:account) { Account.create!(name: 'Loop demo') }
  let(:inbox) { Inbox.create!(account: account, name: 'Loop', channel: Channel::Api.create!(account: account)) }
  let(:bot) { Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop').agent_bot }
  let(:conversation) do
    contact = Contact.create!(account: account, name: 'Supplier')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: 'supplier-1')
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: link)
  end

  around do |example|
    previous = ActiveJob::Base.queue_adapter
    ActiveJob::Base.queue_adapter = :test
    with_modified_env(OMNI_AI_ENABLED: 'true') { example.run }
  ensure
    ActiveJob::Base.queue_adapter = previous
  end

  before { allow(Omni::AiReplyJob).to receive(:perform_later) }

  def round(text, answers: 1)
    conversation.messages.create!(account: account, inbox: inbox, message_type: :incoming, content: text, sender: conversation.contact)
    answers.times { conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Hello', sender: bot) }
  end

  def handed_over? = Omni::ConversationEvent.exists?(conversation_id: conversation.id, event_type: 'bot_handover')

  it 'hands over at the same sentence for the third time, and runs no bot for it' do
    2.times { round('Thank you for your message, we will reply soon.') }
    expect(handed_over?).to be(false)
    round('Thank you for your message, we will reply soon.', answers: 0)

    expect(handed_over?).to be(true)
    expect(Omni::AiReplyJob).to have_received(:perform_later).twice
    note = conversation.messages.where(private: true).last
    expect(note.content).to include('automatic system')
    expect(note.content_attributes).to include('omni_kind' => 'note', 'omni_notice' => 'another_system')
  end

  it 'hands over after thirty of their messages that a bot answered in ten minutes' do
    30.times { |n| round("Order #{n}") }
    expect(handed_over?).to be(false)
    round('Order 31', answers: 0)

    expect(handed_over?).to be(true)
  end

  it 'counts messages of the customer, not the three a flow sends for each' do
    14.times { |n| round("Step #{n}", answers: 3) }

    expect(handed_over?).to be(false)
  end

  it 'takes a menu entry of ours that is tapped again and again for a choice' do
    title = 'Delivery and returns'
    4.times do
      round(title, answers: 0)
      conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Pick one', sender: bot,
                                    content_attributes: { 'omni_flow_buttons' => [{ 'title' => title, 'payload' => 'd' }] })
    end

    expect(handed_over?).to be(false)
  end

  it 'sees the same sentence through spaces and line ends' do
    round('Thank you for your message, we will reply soon.')
    round("Thank you for your message, we will reply soon.\n")
    round("\t Thank you for your message, we will reply soon. ", answers: 0)

    expect(handed_over?).to be(true)
  end

  # Every message of every customer passes here: loading the whole chat cost a quarter of its processor time.
  it 'does not load the messages of an ordinary chat' do
    5.times { |n| round("Where is my order number #{n}?") }
    message = conversation.messages.create!(account: account, inbox: inbox, message_type: :incoming, content: 'And where is this one?',
                                            sender: conversation.contact)
    asked = []
    note = ->(*, payload) { asked << payload[:sql] }
    ActiveSupport::Notifications.subscribed(note, 'sql.active_record') { expect(Omni::BotLoop.stop!(message)).to be(false) }

    expect(asked.grep(/FROM "messages"/).size).to eq(1)
    expect(asked.grep(/"messages"\.\*/)).to be_empty
  end

  it 'leaves a person alone who answers a menu or repeats a sentence on another day' do
    4.times { round('1') }
    [3.hours, 2.hours, 1.hour].each { |ago| travel_to(ago.ago) { round('What are your opening hours?') } }
    round('What are your opening hours?')

    expect(handed_over?).to be(false)
  end
end
