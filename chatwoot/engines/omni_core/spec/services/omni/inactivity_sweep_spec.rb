# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Phase 8 S8 (B6): warning, then close, for a customer who stops answering the bot.
RSpec.describe Omni::InactivitySweep do
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:workspace) { Account.create!(name: 'Acme Inactivity') }
  let(:config) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Quiet Web', tag: 'quiet_web' })
  end
  let(:form) do
    { 'enabled' => true, 'warning_after_minutes' => 10, 'warning_text' => 'Still there?',
      'close_after_minutes' => 5, 'closing_text' => 'Goodbye' }
  end

  def turn_on!(channel = config, settings = form)
    channel.update!(inactivity_settings: Omni::ChannelConfig.inactivity_from(settings, channel.inactivity_settings))
  end

  def conversation_on(inbox, source_id: SecureRandom.hex(8))
    contact = Contact.create!(account: workspace, name: 'Nour Fake')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: link)
  end

  def customer!(conversation, content = 'Hi')
    conversation.messages.create!(account: workspace, inbox: conversation.inbox, sender: conversation.contact,
                                  message_type: :incoming, content: content)
  end

  def bot!(conversation, content = 'How can I help?')
    conversation.messages.create!(account: workspace, inbox: conversation.inbox, sender: Omni::FlowWorkspace.bot_for!(workspace),
                                  message_type: :outgoing, content: content)
  end

  def answered_conversation(channel = config)
    turn_on!(channel)
    conversation = conversation_on(channel.inbox)
    customer!(conversation)
    bot!(conversation)
    conversation
  end

  def sweep_after(duration)
    travel(duration)
    described_class.run
  end

  def templates(conversation)
    conversation.messages.where(message_type: :template).reorder(:id).pluck(:content)
  end

  def person
    user = User.create!(email: "quiet.#{SecureRandom.hex(3)}@demo.local", name: 'Quiet Agent',
                        password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    user
  end

  it 'warns once after the delay, then closes with the closing text' do
    conversation = answered_conversation
    sweep_after(9.minutes)
    expect(templates(conversation)).to be_empty

    sweep_after(2.minutes)
    sweep_after(1.minute)
    expect(templates(conversation)).to eq(['Still there?'])

    sweep_after(5.minutes)
    sweep_after(5.minutes)
    expect(templates(conversation)).to eq(['Still there?', 'Goodbye'])
    expect(conversation.reload).to be_resolved
    events = Omni::ConversationEvent.for_account(workspace.id).where(conversation_id: conversation.id, event_type: 'resolved')
    expect(events.pluck(:summary)).to eq(['Closed for inactivity'])
  end

  it 'starts over when the customer answers, and says nothing while they wait for us' do
    conversation = answered_conversation
    sweep_after(11.minutes)
    customer!(conversation, 'Yes')
    sweep_after(1.hour)
    expect(templates(conversation)).to eq(['Still there?'])
    expect(conversation.reload).to be_open

    bot!(conversation)
    sweep_after(11.minutes)
    expect(templates(conversation)).to eq(['Still there?', 'Still there?'])
  end

  it 'leaves a conversation a person holds, is queued for, or wrote in' do
    assigned = answered_conversation
    assigned.update!(assignee: person)
    wrote = answered_conversation
    wrote.messages.create!(account: workspace, inbox: wrote.inbox, sender: person, message_type: :outgoing, content: 'Me')
    queued = answered_conversation
    Omni::ConversationEvent.record!(account: workspace, conversation: queued, event_type: 'bot_handover', summary: 'Handover')

    sweep_after(1.hour)
    sweep_after(1.hour)

    [assigned, wrote, queued].each do |conversation|
      expect(templates(conversation)).to be_empty
      expect(conversation.reload).not_to be_resolved
    end
  end

  it 'does not take a greeting for an answer: nothing a bot holds' do
    turn_on!
    conversation = conversation_on(config.inbox)
    customer!(conversation)
    conversation.messages.create!(account: workspace, inbox: config.inbox, message_type: :template, content: 'Welcome')

    sweep_after(1.hour)

    expect(templates(conversation)).to eq(['Welcome'])
    expect(conversation.reload).to be_open
  end

  # The customer's message was built on a conversation read before the sweep closed it.
  it 'reopens for a customer message that crossed the auto close' do
    conversation = answered_conversation
    loaded = Conversation.find(conversation.id)
    loaded.status
    sweep_after(11.minutes)
    sweep_after(6.minutes)
    expect(conversation.reload).to be_resolved

    customer!(loaded, 'Wait')

    expect(conversation.reload).to be_open
  end

  it 'starts counting again when a delay is changed, not for conversations already quiet' do
    conversation = answered_conversation
    travel(9.minutes)
    turn_on!(config, form.merge('warning_after_minutes' => 1))

    sweep_after(1.hour)

    expect(templates(conversation)).to be_empty
  end

  it 'keeps counting when only a text is changed' do
    conversation = answered_conversation
    travel(1.minute)
    turn_on!(config, form.merge('warning_text' => 'Are you there?'))

    sweep_after(10.minutes)

    expect(templates(conversation)).to eq(['Are you there?'])
  end

  it 'counts the close from the bot message that came after the warning' do
    # The close is much longer than the warning, so the conversation is quiet enough to be looked at.
    turn_on!(config, form.merge('warning_after_minutes' => 5, 'close_after_minutes' => 60))
    conversation = conversation_on(config.inbox)
    customer!(conversation)
    bot!(conversation)
    sweep_after(6.minutes)
    travel(40.minutes)
    bot!(conversation, 'Your order has shipped')

    sweep_after(21.minutes)
    expect(conversation.reload).to be_open

    sweep_after(40.minutes)
    expect(conversation.reload).to be_resolved
  end

  it 'waits for a held tool call to be decided before it warns or closes' do
    turn_on!(config, form.merge('warning_after_minutes' => 1, 'close_after_minutes' => 1))
    conversation = conversation_on(config.inbox)
    customer!(conversation)
    bot!(conversation, 'One moment')
    bot!(conversation, 'Waiting for approval').update!(private: true, content_attributes: { 'omni_awaiting_approval' => true })

    # omni-flows expires the approval at six minutes, then hands over.
    sweep_after(390.seconds)
    expect(templates(conversation)).to be_empty

    # Nobody decided and nothing more came: the usual rules again.
    sweep_after(2.minutes)
    expect(templates(conversation)).to eq(['Still there?'])
  end

  it 'closes without a warning when none is set' do
    turn_on!(config, form.merge('warning_after_minutes' => nil, 'warning_text' => ''))
    conversation = conversation_on(config.inbox)
    customer!(conversation)
    bot!(conversation)

    sweep_after(6.minutes)

    expect(templates(conversation)).to eq(['Goodbye'])
    expect(conversation.reload).to be_resolved
  end

  it 'sends nothing outside the WhatsApp reply window, and still closes' do
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: '+15550109101', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-token', 'phone_number_id' => '10101',
                         'business_account_id' => '20101', 'app_secret' => 'demo-meta-app-secret' }
    )
    inbox = Inbox.create!(account: workspace, name: 'Quiet WA', channel: channel)
    whatsapp = Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'quiet_wa')
    turn_on!(whatsapp)
    conversation = conversation_on(inbox, source_id: '15550100101')
    customer!(conversation)
    bot!(conversation)

    sweep_after(25.hours)
    sweep_after(6.minutes)

    expect(templates(conversation)).to be_empty
    expect(conversation.reload).to be_resolved
  end

  it 'ignores conversations that went quiet before it was switched on' do
    conversation = conversation_on(config.inbox)
    customer!(conversation)
    bot!(conversation)
    travel(1.minute)
    turn_on!

    sweep_after(1.hour)

    expect(templates(conversation)).to be_empty
  end

  it 'announces both events to flows' do
    Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true)
    conversation = answered_conversation
    inactive = have_enqueued_job(Omni::FlowEventJob).with(workspace.id, hash_including('event' => 'conversation_inactive'))
    closed = have_enqueued_job(Omni::FlowEventJob).with(workspace.id, hash_including('event' => 'conversation_auto_closed'))

    with_modified_env(OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'quiet-flows-secret') do
      expect { sweep_after(11.minutes) }.to inactive
      expect { sweep_after(6.minutes) }.to closed
      expect(conversation.reload).to be_resolved
    end
  end

  it 'does not close again a conversation reopened with nothing new from the customer' do
    conversation = answered_conversation
    sweep_after(11.minutes)
    sweep_after(6.minutes)
    travel(1.minute)
    conversation.reload.update!(status: :open)

    sweep_after(1.hour)

    expect(templates(conversation)).to eq(['Still there?', 'Goodbye'])
    expect(conversation.reload).to be_open
  end

  describe 'the chats it looks at' do
    def looked_at
      sweep = described_class.new(config.reload)
      seen = []
      allow(sweep).to receive(:step) { |conversation| seen << conversation }
      sweep.call
      seen
    end

    it 'leaves out in the database what waits for a person' do
      with_bot = answered_conversation
      queued = answered_conversation
      Omni::QueueEntry.create!(account: workspace, conversation: queued, status: 'queued', enqueued_at: Time.current,
                               workgroup: Omni::Workgroup.create!(account: workspace, name: 'People', priority: 1))
      handed_over = answered_conversation
      Omni::ConversationEvent.record!(account: workspace, conversation: handed_over, event_type: 'bot_handover', summary: 'Handover')
      travel(1.hour)

      expect(looked_at).to eq([with_bot])

      # Resolved and open again: the bot has it back.
      Omni::ConversationEvent.record!(account: workspace, conversation: handed_over, event_type: 'resolved', summary: 'Resolved')
      expect(looked_at).to contain_exactly(with_bot, handed_over)
    end

    it 'forgets a chat days after it could have been closed, but not while the company was suspended' do
      conversation = answered_conversation
      travel(2.days)
      expect(looked_at).to eq([conversation])
      travel(3.days)
      expect(looked_at).to be_empty

      allow(Omni::CompanyStatus).to receive(:resumed_at).and_return(1.hour.ago)
      expect(looked_at).to eq([conversation])
    end
  end

  it 'refuses settings it cannot run' do
    [{ 'close_after_minutes' => nil }, { 'close_after_minutes' => 0 }, { 'warning_after_minutes' => 'soon' },
     { 'warning_after_minutes' => nil }, { 'closing_text' => 'x' * 1001 }].each do |change|
      expect { turn_on!(config, form.merge(change)) }.to raise_error(ActiveRecord::RecordInvalid), change.inspect
      config.reload
    end
    expect(Omni::CronSchedule.schedule_hash[Omni::CronSchedule::INACTIVITY_JOB_NAME]['class']).to eq('Omni::InactivitySweepJob')
  end
end
