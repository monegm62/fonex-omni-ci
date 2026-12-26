# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../meta_webhook_helper'

# mi-11, A48, A50: the bot is silent while a person answers from Meta's own apps, or another app holds the chat.
RSpec.describe 'Somebody answers outside the product', type: :request do
  include MetaWebhookHelper
  include ActiveSupport::Testing::TimeHelpers

  let(:account) { Account.create!(name: 'Elsewhere demo') }
  let(:page) { connect('messenger', 'page-1', account: account, secret: 'page-secret') }
  let(:instagram) { connect('instagram_dm', 'ig-1', account: account, secret: 'ig-secret') }

  around { |example| with_modified_env(OMNI_AI_ENABLED: 'true') { example.run } }

  # written: Meta's own time of the event.
  def deliver(config, event, key: :messaging, written: Time.current)
    event = event.merge(timestamp: (written.to_f * 1000).to_i)
    messenger = config.channel_kind == 'messenger'
    post_signed(messenger ? '/bot' : '/webhooks/instagram',
                meta_body(messenger ? 'page' : 'instagram', config.external_account_id, key => [event]),
                messenger ? 'page-secret' : 'ig-secret')
  end

  def copy(config, mid, **more)
    { sender: { id: config.external_account_id }, recipient: { id: 'customer-1' }, timestamp: 1_700_000_000_000,
      message: { mid: mid, text: 'I am on it', is_echo: true }.merge(more) }
  end

  def conversation_of(config) = config.inbox.conversations.last
  def bot_may_answer?(config) = Omni::AiChannelRuntime.available_to_ai?(conversation_of(config))

  %i[page instagram].each do |name|
    it "keeps the bot silent after a person answered from the #{name} inbox, until the conversation is resolved" do
      config = public_send(name)
      deliver(config, page_message(config.external_account_id, 'm1'))
      expect(bot_may_answer?(config)).to be(true)

      travel_to(2.minutes.from_now) do
        deliver(config, copy(config, 'e1'))
        expect(bot_may_answer?(config)).to be(false)
        expect { deliver(config, page_message(config.external_account_id, 'm2', 'And the price?')) }
          .not_to have_enqueued_job(Omni::AiReplyJob)
      end
      travel_to(3.minutes.from_now) do
        Omni::ConversationEvent.record!(account: account, conversation: conversation_of(config), event_type: 'resolved', summary: 'x')
        expect(bot_may_answer?(config)).to be(true)
      end
    end
  end

  it 'lets the bot answer again after a day without such an answer' do
    deliver(page, page_message('page-1', 'm1'))
    travel_to(2.minutes.from_now) { deliver(page, copy(page, 'e1', app_id: 263_902_037_430_900)) }

    travel_to(23.hours.from_now) { expect(bot_may_answer?(page)).to be(false) }
    travel_to(25.hours.from_now) { expect(bot_may_answer?(page)).to be(true) }
  end

  it 'measures from the first message that waits, by the time it was written' do
    deliver(page, page_message('page-1', 'm1', 'Hi'), written: 60.seconds.ago)
    deliver(page, page_message('page-1', 'm2', 'Are you open?'), written: 5.seconds.ago)
    deliver(page, copy(page, 'e1'))
    expect(bot_may_answer?(page)).to be(false)
  end

  it 'knows an instant reply whose webhook came late' do
    deliver(page, page_message('page-1', 'm1'))
    travel_to(3.minutes.from_now) { deliver(page, copy(page, 'late'), written: 3.minutes.ago + 1.second) }

    expect(bot_may_answer?(page)).to be(true)
  end

  describe 'when that person stops answering' do
    include ActiveSupport::Testing::TimeHelpers

    let(:support) do
      Omni::WorkgroupManager.new(account: account).create!(attrs: { name: 'Support', priority: 3, max_concurrent_conversations: 3,
                                                                    member_ids: [] })
    end
    let(:noon) { Time.utc(2027, 1, 10, 12, 0) } # a Sunday

    def queued? = Omni::QueueEntry.where(conversation_id: conversation_of(page).id).active.exists?
    def look(at) = travel_to(at) { Omni::ElsewhereUnansweredJob.perform_now(page.inbox.messages.incoming.last.id) }

    # A question, an answer from the phone, and a second question.
    def held_chat(start = noon)
      Omni::RoutingRule.create!(account: account, inbox: page.inbox, workgroup: support, name: 'All', enabled: true)
      travel_to(start) { deliver(page, page_message('page-1', 'm1')) }
      Omni::QueueEntry.where(account_id: account.id).delete_all
      travel_to(start + 5.minutes) { deliver(page, copy(page, 'e1')) }
      travel_to(start + 6.minutes) { deliver(page, page_message('page-1', 'm2', 'And the price?')) }
    end

    it 'gives the chat to the queue after half an hour, and the bot stays silent' do
      held_chat
      look(noon + 20.minutes)
      expect(queued?).to be(false)
      look(noon + 37.minutes)

      expect(queued?).to be(true)
      travel_to(noon + 38.minutes) { expect(bot_may_answer?(page)).to be(false) }
    end

    it 'leaves it when they answered meanwhile' do
      held_chat
      travel_to(noon + 10.minutes) { deliver(page, copy(page, 'e2')) }
      look(noon + 37.minutes)

      expect(queued?).to be(false)
    end

    it 'counts business hours only' do
      Omni::WorkspaceSetting.find_or_create_by!(account: account)
                            .update!(timezone: 'UTC', work_availability: { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' })
      evening = noon + 6.hours
      held_chat(evening)
      look(evening + 37.minutes)
      expect(queued?).to be(false)
      look(noon + 22.hours) # ten in the morning
      expect(queued?).to be(true)
    end

    { 'sends no out-of-hours notice into the chat they hold' => [true, 0],
      'sends it when nobody has answered' => [false, 1] }.each do |name, (answered, notices)|
      it name do
        Omni::WorkspaceSetting.find_or_create_by!(account: account).update!(
          timezone: 'UTC', supported_locales: %w[en], default_locale: 'en', auto_reply_texts: { 'en' => { 'out_of_hours' => 'Closed' } },
          work_availability: { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' }
        )
        closing = noon + 5.hours
        travel_to(closing - 10.minutes) { deliver(page, page_message('page-1', 'm1')) }
        travel_to(closing - 5.minutes) { deliver(page, copy(page, 'e1')) } if answered
        travel_to(closing + 5.minutes) do
          deliver(page, page_message('page-1', 'm2', 'And the price?'))
          Omni::OutOfHoursReplyService.maybe_send!(conversation_of(page), message: page.inbox.messages.incoming.last)
        end

        expect(page.inbox.messages.where(content: 'Closed').count).to eq(notices)
      end
    end
  end

  it 'takes neither an instant reply nor another program for a person' do
    deliver(page, page_message('page-1', 'm1'))
    deliver(page, copy(page, 'instant'))
    travel_to(2.minutes.from_now) { deliver(page, copy(page, 'program', app_id: 42)) }

    expect(bot_may_answer?(page)).to be(true)
  end

  it 'does the same for an answer from the WhatsApp Business phone app' do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200006901', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-e', 'business_account_id' => 'waba-e', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: 'WA Elsewhere', channel: channel)
    receive = lambda do |value, echo|
      params = { entry: [{ changes: [{ value: value }] }] }.with_indifferent_access
      Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: params, outgoing_echo: echo).perform
    end
    receive.call({ contacts: [{ wa_id: '201200006902', profile: { name: 'Mona' } }],
                   messages: [{ from: '201200006902', id: 'wamid.in', type: 'text', text: { body: 'Hi' } }] }, false)
    conversation = inbox.conversations.last
    expect(Omni::AiChannelRuntime.available_to_ai?(conversation)).to be(true)

    travel_to(2.minutes.from_now) do
      receive.call(
        { message_echoes: [{ from: '201200006901', to: '201200006902', id: 'wamid.out', type: 'text', text: { body: 'Yes?' } }] }, true
      )
      expect(Omni::AiChannelRuntime.available_to_ai?(conversation.reload)).to be(false)
    end
  end

  %i[page instagram].each do |name|
    it "stores what comes on standby for #{name}, and starts no bot" do
      config = public_send(name)
      expect { deliver(config, page_message(config.external_account_id, 's1', 'Are you there?'), key: :standby) }
        .not_to have_enqueued_job(Omni::AiReplyJob)

      expect(texts(config)).to eq(['Are you there?'])
      expect { deliver(config, page_message(config.external_account_id, 's2')) }.to have_enqueued_job(Omni::AiReplyJob)
    end
  end
end
