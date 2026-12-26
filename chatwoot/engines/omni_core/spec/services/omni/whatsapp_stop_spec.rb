# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# After a stop no bot answers, and the customer says once what to stop: offers, or every message (wa-3).
RSpec.describe 'A stop on WhatsApp' do
  include ActiveSupport::Testing::TimeHelpers

  let!(:account) { Account.create!(name: 'Stop Question WS') }

  around do |example|
    previous = ActiveJob::Base.queue_adapter
    ActiveJob::Base.queue_adapter = :test
    with_modified_env(OMNI_AI_ENABLED: 'true') { example.run }
  ensure
    ActiveJob::Base.queue_adapter = previous
  end

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end
  let!(:channel) do
    Channel::Whatsapp.create!(
      account: account, phone_number: '+201200006501', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-q', 'business_account_id' => 'waba-q', 'app_secret' => 'sec' }
    ).tap { |created| created.update_columns(message_templates: templates) }
  end
  let(:templates) do
    [{ 'name' => 'order_update', 'language' => 'en_US', 'category' => 'UTILITY', 'status' => 'APPROVED',
       'components' => [{ 'type' => 'BODY', 'text' => 'Your order is on its way' }] }]
  end
  let!(:inbox) { Inbox.create!(account: account, name: 'WA Question', channel: channel) }
  let!(:contact) { Contact.create!(account: account, name: 'Stop Demo', phone_number: '+201200006502') }
  let!(:contact_inbox) { ContactInbox.create!(contact: contact, inbox: inbox, source_id: '201200006502') }
  let!(:conversation) { Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox) }
  let(:rows) { Omni::CampaignOptOut.for_account(account.id) }

  before { Redis::Alfred.delete("omni:stop:asked:#{contact_inbox.id}") }

  def incoming(content, button: nil)
    conversation.messages.create!(
      account: account, inbox: inbox, sender: contact, message_type: :incoming, content: content,
      content_attributes: button ? { whatsapp_button_reply: { payload: button } } : {}
    )
  end

  def questions = conversation.messages.outgoing.reorder(:id).select { |m| m.content_attributes['omni_kind'] == 'stop_question' }

  it 'starts no bot on a stop message, and starts one on any other' do
    expect { incoming('STOP') }.not_to have_enqueued_job(Omni::AiReplyJob)
    expect { incoming('Where is my order?') }.to have_enqueued_job(Omni::AiReplyJob)
  end

  it 'looks at an ordinary message with few questions to the database' do
    bot = Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop').agent_bot
    conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Hello', sender: bot)
    message = Message.find(incoming('Where is my order, it is late?').id)
    queries = []
    count = ->(*, payload) { queries << payload[:sql] unless payload[:cached] || payload[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(count, 'sql.active_record') { Omni::AutomationGate.open?(message) }

    expect(queries.size).to be <= 7
  end

  it 'asks once, with two buttons, in the language of the customer' do
    contact.update!(additional_attributes: { 'language' => 'ar' })
    incoming('إيقاف')
    incoming('إيقاف')

    expect(questions.size).to eq(1)
    expect(questions.first.content_type).to eq('input_select')
    expect(questions.first.content_attributes['items'].pluck('title')).to eq(['إيقاف العروض فقط', 'إيقاف كل الرسائل'])
    expect(questions.first.content_attributes['items'].pluck('title').map(&:length)).to all(be <= 20)
  end

  it 'asks nothing after the button that says offers' do
    incoming('Stop promotions', button: 'Stop promotions')

    expect(rows.count).to eq(1)
    expect(questions).to be_empty
  end

  it 'keeps the stop to offers when the customer says so, and starts no bot' do
    incoming('STOP')
    expect { incoming('Stop offers only', button: 'omni-stop:offers') }.not_to have_enqueued_job(Omni::AiReplyJob)

    expect(rows.pluck(:all_messages)).to eq([false])
  end

  # The second words of each pair are the first buttons: they are still in customers' chats.
  { 'all' => ['Stop all messages', 'All messages', 'كل الرسائل'],
    'offers' => ['Stop offers only', 'Offers only', 'العروض فقط'] }.each do |choice, titles|
    titles.each do |title|
      %w[tapped typed].each do |how|
        it "takes \"#{title}\", #{how}, as the answer to the question" do
          incoming('STOP')
          answer = -> { incoming(title, button: ("omni-stop:#{choice}" if how == 'tapped')) }
          expect(&answer).not_to have_enqueued_job(Omni::AiReplyJob)

          expect(rows.pluck(:all_messages)).to eq([choice == 'all'])
          expect(questions.size).to eq(1)
        end
      end
    end
  end

  it 'takes the answer in a new conversation too' do
    incoming('STOP')
    conversation.update!(status: :resolved)
    later = Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
    later.messages.create!(account: account, inbox: inbox, sender: contact, message_type: :incoming, content: 'كل الرسائل')

    expect(rows.pluck(:all_messages)).to eq([true])
  end

  ['Stop all messages', 'إيقاف كل الرسائل', 'وقف كل الرسايل', 'stop all messages!'].each do |words|
    it "stops every message at \"#{words}\" without a question before or after it" do
      incoming(words)

      expect(rows.pluck(:all_messages, :source)).to eq([[true, 'keyword']])
      expect(questions).to be_empty
    end
  end

  it 'does not read the short words of the first buttons as an answer when nothing was asked' do
    ['All messages', 'العروض فقط', 'stop all messages about order 5'].each { |words| incoming(words) }

    expect(rows).to be_empty
  end

  describe 'the conversation afterwards' do
    let(:bot) { Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop').agent_bot }
    let(:reason) { Omni::ConversationEvent.where(conversation_id: conversation.id, event_type: 'resolved').last&.metadata }

    def close = Omni::StopConversationCloseJob.perform_now(conversation.id)

    it 'waits an hour for the answer to the question, and a minute when nothing was asked' do
      freeze_time do
        expect { incoming('STOP') }.to have_enqueued_job(Omni::StopConversationCloseJob).at(1.hour.from_now)
        expect { incoming('Stop all messages') }.to have_enqueued_job(Omni::StopConversationCloseJob).at(1.minute.from_now)
      end
    end

    it 'closes, with its reason, and asks for no rating' do
      inbox.update!(csat_survey_enabled: true)
      incoming('STOP')
      close

      expect(conversation.reload).to be_resolved
      expect(reason).to eq('reason' => 'customer_stop')
      expect { CsatSurveyService.new(conversation: conversation).perform }.not_to change(Message, :count)
      expect(Omni::ConversationOwner.may_act?(conversation, 'conversation_resolved')).to be(false)
    end

    it 'closes after a bot has answered what came before the stop' do
      incoming('Where is my order?')
      conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'On its way', sender: bot)
      incoming('Stop all messages')
      close

      expect(conversation.reload).to be_resolved
    end

    it 'stays open while a question of the customer waits, before or after the stop' do
      incoming('Where is my order?')
      incoming('STOP')
      close
      expect(conversation.reload).to be_open

      conversation.messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'On its way', sender: bot)
      incoming('And the invoice?')
      close
      expect(conversation.reload).to be_open
    end

    it 'stays with the person who has it' do
      incoming('STOP')
      user = User.create!(name: 'Sales', email: 'stop.sales@demo.local', password: 'Password123!')
      AccountUser.create!(account: account, user: user, role: :agent)
      conversation.update_columns(assignee_id: user.id)
      close

      expect(conversation.reload).to be_open
    end
  end

  it 'refuses a service template to somebody who stopped every message, and only to them' do
    send_template = lambda do
      Omni::MarketingOptOutGuard.ensure_allowed!(account: account, channel: channel, recipient: '201200006502',
                                                 template_name: 'order_update', language: 'en_US')
    end
    incoming('STOP')
    expect(&send_template).not_to raise_error

    incoming('Stop all messages', button: 'omni-stop:all')
    expect(&send_template).to raise_error(Omni::MarketingOptOutGuard::CustomerOptedOutError)
  end
end
