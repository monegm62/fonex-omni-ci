# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../meta_webhook_helper'

# mi-5: a long answer is sent in parts Meta takes, and people get what Meta refused.
# mi-16, wa-9: an answer that comes too late never makes the same message go out twice.
# mi-18: no message text in the server log.
RSpec.describe 'Sending on Messenger, Instagram and WhatsApp' do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'Sending demo') }
  let(:sales) { User.create!(name: 'Sales', email: 'send.sales@demo.local', password: 'Password123!') }
  let(:bot) { Omni::AiActor.for(account: account, agent_id: 7, agent_name: 'Shop').agent_bot }
  let(:instagram) { connect('instagram_dm', 'ig-1', account: account, secret: 's') }
  let(:messenger) { connect('messenger', 'page-1', account: account, secret: 's') }
  let(:refusal) { { error: { code: 100, message: 'Length must be shorter' } }.to_json }

  def conversation_in(inbox, source_id: 'customer-1')
    contact = Contact.create!(account: account, name: 'Mona')
    link = ContactInbox.create!(contact: contact, inbox: inbox, source_id: source_id)
    Conversation.create!(account: account, inbox: inbox, contact: contact, contact_inbox: link).tap do |conversation|
      conversation.messages.create!(account: account, inbox: inbox, message_type: :incoming, content: 'Hi', sender: contact)
    end
  end

  def answer(inbox, text, sender: bot, **more)
    conversation_in(inbox).messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: text, sender: sender, **more)
  end

  def sends_to(host) = a_request(:post, %r{graph\.#{host}\.com/v[\d.]+/[^/]+/messages})
  def stub_sends(host) = stub_request(:post, %r{graph\.#{host}\.com/v[\d.]+/[^/]+/messages})

  # The texts Meta got, in order, whichever way the request carries them.
  def record_sends(host)
    sent = []
    stub_sends(host).to_return do |request|
      body = request.body.start_with?('{') ? JSON.parse(request.body) : Rack::Utils.parse_nested_query(request.body)
      sent << body.dig('message', 'text')
      { status: 200, body: { message_id: "mid.#{sent.size}" }.to_json, headers: MetaWebhookHelper::JSON_ANSWER }
    end
    sent
  end

  it 'sends a 700-character Arabic answer on Instagram in two parts of at most 1000 bytes, cut after a sentence' do
    sent = record_sends('instagram')
    text = "#{'كل المنتجات متاحة للتوصيل خلال يومين. ' * 19}شكرا لك."
    message = answer(instagram.inbox, text)
    SendReplyJob.perform_now(message.id)

    expect(text.length).to be > 700
    expect(sent.size).to eq(2)
    expect(sent.map(&:bytesize)).to all(be <= 1000)
    expect(sent.first).to end_with('.')
    expect(sent.join(' ').squish).to eq(text.squish)
    expect(message.reload).to have_attributes(status: 'sent', source_id: 'mid.2')
  end

  it 'does not store the copies of the parts as new messages' do
    record_sends('instagram')
    message = answer(instagram.inbox, 'word ' * 380)
    SendReplyJob.perform_now(message.id)
    copies = %w[mid.1 mid.2].map do |mid|
      { sender: { id: 'ig-1' }, recipient: { id: 'customer-1' }, message: { mid: mid, text: 'word', is_echo: true } }
    end

    expect { Webhooks::InstagramEventsJob.perform_now([{ id: 'ig-1', messaging: copies }]) }.not_to change(Message, :count)
  end

  it 'keeps a Messenger text under 2000 characters, and a word without spaces too' do
    sent = record_sends('facebook')
    SendReplyJob.perform_now(answer(messenger.inbox, 'x' * 4500).id)

    expect(sent.map(&:length)).to all(be < 2000)
    expect(sent.join).to eq('x' * 4500)
  end

  it 'keeps a long flow step whole for the send to cut' do
    long = { 'kind' => 'text', 'text' => 'س' * 1500 }

    expect(Omni::FlowItem.new(long).message_for('instagram')[:content].length).to eq(1500)
  end

  { 'instagram' => 'instagram', 'messenger' => 'facebook' }.each do |kind, host|
    it "gives the conversation to people when Meta refuses an automatic message on #{kind}" do
      stub_sends(host).to_return(status: 400, body: refusal, headers: MetaWebhookHelper::JSON_ANSWER)
      message = answer(send(kind).inbox, 'Hello')
      SendReplyJob.perform_now(message.id)

      expect(message.reload.status).to eq('failed')
      expect(Omni::AiChannelRuntime.held_by_human?(message.conversation)).to be(true)
    end

    it "leaves the conversation with the person whose message was refused on #{kind}" do
      stub_sends(host).to_return(status: 400, body: refusal, headers: MetaWebhookHelper::JSON_ANSWER)
      message = answer(send(kind).inbox, 'Hello', sender: sales)
      SendReplyJob.perform_now(message.id)

      expect(Omni::ConversationEvent.where(conversation_id: message.conversation_id, event_type: 'bot_handover')).to be_empty
    end

    it "asks Meta once on #{kind} when its answer does not come, and says so" do
      stub_sends(host).to_raise(Net::ReadTimeout)
      message = answer(send(kind).inbox, 'Hello', sender: sales)

      expect { SendReplyJob.perform_now(message.id) }.not_to raise_error
      expect(sends_to(host)).to have_been_made.once
      expect(message.reload).to have_attributes(status: 'failed', external_error: 'meta_no_answer')
    end
  end

  { 'instagram' => ['instagram', 'x' * 2500], 'messenger' => ['facebook', 'x' * 5000] }.each do |kind, (host, text)|
    [['refuses', { status: 400, body: { error: { code: 100, message: 'no' } }.to_json, headers: MetaWebhookHelper::JSON_ANSWER }],
     ['does not answer', Net::ReadTimeout], ['cannot be reached for', Net::OpenTimeout],
     ['answers without sense for', { status: 200, body: '<html>', headers: { 'Content-Type' => 'text/html' } }]].each do |what, outcome|
      it "sends nothing after a part that Meta #{what} on #{kind}, files included" do
        calls = 0
        stub_sends(host).to_return do
          calls += 1
          next { status: 200, body: { message_id: 'mid.1' }.to_json, headers: MetaWebhookHelper::JSON_ANSWER } if calls == 1

          outcome.is_a?(Class) ? raise(outcome) : outcome
        end
        message = conversation_in(send(kind).inbox).messages.new(account: account, inbox: send(kind).inbox, message_type: :outgoing,
                                                                 content: text, sender: sales)
        file = { account_id: account.id, file_type: :image, external_url: 'https://img.example.test/a.jpg' }
        message.attachments.new(file) if kind == 'messenger'
        message.save!
        SendReplyJob.perform_now(message.id)

        expect(calls).to eq(2)
        expect(message.reload.status).to eq('failed')
      end
    end
  end

  { 'instagram' => 'instagram', 'messenger' => 'facebook' }.each do |kind, host|
    it "gives the conversation to people when an automatic message gets no answer on #{kind}, with a note of its own" do
      stub_sends(host).to_raise(Net::ReadTimeout)
      message = answer(send(kind).inbox, 'Hello')
      SendReplyJob.perform_now(message.id)

      expect(Omni::AiChannelRuntime.held_by_human?(message.conversation)).to be(true)
      notes = message.conversation.messages.where(private: true)
      expect(notes.map { |note| note.content_attributes['omni_notice'] }).to eq(['meta_no_answer'])
    end

    it "tries again when #{kind} could not be reached, and in the end tells people" do
      reached = false
      stub_sends(host).to_return do
        raise Net::OpenTimeout unless reached

        { status: 200, body: { message_id: 'mid.1' }.to_json, headers: MetaWebhookHelper::JSON_ANSWER }
      end
      later = answer(send(kind).inbox, 'Hello')
      assert_enqueued_with(job: SendReplyJob, args: [later.id]) { SendReplyJob.perform_now(later.id) }
      expect(later.reload.status).to eq('sent')
      reached = true
      perform_enqueued_jobs(only: SendReplyJob)
      expect(later.reload.source_id).to eq('mid.1')

      reached = false
      never = later.conversation.messages.create!(account: account, inbox: later.inbox, message_type: :outgoing,
                                                  content: 'Again', sender: bot)
      Omni::MetaReplyDelivery::NotConnected::ATTEMPTS.times { perform_enqueued_jobs(only: SendReplyJob) }
      expect(sends_to(host)).to have_been_made.times(2 + Omni::MetaReplyDelivery::NotConnected::ATTEMPTS)
      expect(never.reload).to have_attributes(status: 'failed', external_error: 'meta_unreachable')
      expect(Omni::AiChannelRuntime.held_by_human?(never.conversation)).to be(true)
    end

    it "gives a file a minute on #{kind}, and a text 15 seconds" do
      seen = []
      allow(Net::HTTP).to receive(:new).and_wrap_original do |original, *args|
        original.call(*args).tap do |http|
          allow(http).to(receive(:read_timeout=).and_wrap_original { |set, value| (seen << value) && set.call(value) })
        end
      end
      stub_sends(host).to_return(status: 200, body: { message_id: 'mid.1' }.to_json, headers: MetaWebhookHelper::JSON_ANSWER)
      message = conversation_in(send(kind).inbox).messages.new(account: account, inbox: send(kind).inbox, message_type: :outgoing,
                                                               content: 'Here', sender: sales)
      message.attachments.new(account_id: account.id, file_type: :image, external_url: 'https://img.example.test/a.jpg')
      message.save!
      seen.clear
      SendReplyJob.perform_now(message.id)

      expect(seen).to match_array([15, 60])
    end
  end

  it 'writes no message text into the log when a message comes in or is refused' do
    logged = StringIO.new
    allow(Rails).to receive(:logger).and_return(ActiveSupport::Logger.new(logged))
    stub_sends('instagram').to_return(status: 400, body: refusal, headers: MetaWebhookHelper::JSON_ANSWER)
    refused = answer(instagram.inbox, 'other secret words')
    event = page_message(instagram.external_account_id, 'mid.9', 'my secret words', from: 'customer-2')
    Webhooks::InstagramEventsJob.new.perform([{ id: 'ig-1', messaging: [event] }])
    Instagram::SendOnInstagramService.new(message: refused).perform

    expect(logged.string).to include('Instagram')
    expect(logged.string).not_to match(/secret words/)
  end

  describe 'WhatsApp' do
    let(:inbox) do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      config = { 'api_key' => 'tok', 'phone_number_id' => 'pn-late', 'business_account_id' => 'waba-late', 'app_secret' => 's' }
      channel = Channel::Whatsapp.create!(account: account, phone_number: '+201200006501', provider: 'whatsapp_cloud',
                                          provider_config: config)
      Inbox.create!(account: account, name: 'WA', channel: channel)
    end
    let(:message) do
      conversation_in(inbox, source_id: '201200006502')
        .messages.create!(account: account, inbox: inbox, message_type: :outgoing, content: 'Hello', sender: sales)
    end
    let(:sends) { a_request(:post, %r{/pn-late/messages}) }

    def status(state, **more)
      Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: { entry: [{ changes: [{ value: {
        statuses: [{ id: 'wamid.late', status: state, timestamp: '1', recipient_id: '201200006502', **more }]
      } }] }] }.with_indifferent_access).perform
    end

    it 'sends once when the answer does not come, and a later report settles it' do
      stub_request(:post, %r{/pn-late/messages}).to_raise(Net::ReadTimeout)
      expect { SendReplyJob.perform_now(message.id) }.not_to raise_error

      expect(sends).to have_been_made.once
      expect(a_request(:post, %r{/pn-late/messages}).with(body: /"biz_opaque_callback_data":"omni-msg:#{message.id}"/)).to have_been_made
      expect(message.reload).to have_attributes(status: 'failed', external_error: 'meta_no_answer')

      status('delivered', biz_opaque_callback_data: "omni-msg:#{message.id}")
      expect(message.reload).to have_attributes(status: 'delivered', source_id: 'wamid.late')
    end

    it 'keeps a report that came before the time ran out' do
      stub_request(:post, %r{/pn-late/messages}).to_return do
        status('delivered', biz_opaque_callback_data: "omni-msg:#{message.id}")
        raise Net::ReadTimeout
      end
      SendReplyJob.perform_now(message.id)

      expect(message.reload).to have_attributes(status: 'delivered', source_id: 'wamid.late', external_error: nil)
    end

    it 'tries again only when the connection was never opened' do
      stub_request(:post, %r{/pn-late/messages}).to_raise(Net::OpenTimeout)

      expect { SendReplyJob.perform_now(message.id) }.to have_enqueued_job(SendReplyJob).with(message.id)
      expect(message.reload.status).to eq('sent')
    end

    # A42
    it 'says that it did not go when the connection stays closed' do
      stub_request(:post, %r{/pn-late/messages}).to_raise(Errno::ECONNREFUSED)
      message # its own send job stays in the queue
      perform_enqueued_jobs(only: SendReplyJob) { SendReplyJob.perform_later(message.id) }

      expect(sends).to have_been_made.times(4)
      expect(message.reload).to have_attributes(status: 'failed', external_error: 'meta_unreachable')
    end

    it 'marks a message failed after a 503 that says nothing' do
      stub_request(:post, %r{/pn-late/messages}).to_return(status: 503, body: '')
      SendReplyJob.perform_now(message.id)

      expect(message.reload).to have_attributes(status: 'failed', external_error: 'meta_no_answer')
    end

    it 'does not take the report of a message of another inbox' do
      foreign = answer(messenger.inbox, 'Hello', sender: sales)
      status('delivered', biz_opaque_callback_data: "omni-msg:#{foreign.id}")

      expect(foreign.reload).to have_attributes(status: 'sent', source_id: nil)
    end
  end
end
