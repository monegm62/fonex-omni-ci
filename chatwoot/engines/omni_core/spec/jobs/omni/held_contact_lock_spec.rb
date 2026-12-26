# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review 2026-12-26, A5 (Chatwoot #17062): a customer who sends many files fills the queue behind the lock of
# their number. After 20 tries the message went to the dead list.
RSpec.describe 'A customer message whose lock stays held', type: :job do
  let(:workspace) { Account.create!(name: 'Acme Held Lock') }
  let(:sender) { '201200009001' }

  after { held.each { |key| Redis::Alfred.delete(key) } }

  def held = @held ||= []

  def hold!(key)
    held << key
    expect(Redis::LockManager.new.lock(key, 120)).to be(true)
  end

  describe Webhooks::WhatsappEventsJob do
    let!(:channel) do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      Channel::Whatsapp.create!(account: workspace, phone_number: '+201200006301', provider: 'whatsapp_cloud',
                                provider_config: { 'api_key' => 'demo', 'phone_number_id' => 'pn-held',
                                                   'business_account_id' => 'waba-held', 'app_secret' => 'demo' })
    end
    let!(:inbox) { Inbox.create!(account: workspace, name: 'WA held', channel: channel) }
    let(:key) { format(Redis::Alfred::WHATSAPP_MESSAGE_MUTEX, inbox_id: inbox.id, sender_id: sender) }

    def payload(*texts, from: sender)
      changes = texts.map do |text|
        { field: 'messages', value: {
          metadata: { display_phone_number: '201200006301', phone_number_id: 'pn-held' },
          contacts: [{ profile: { name: 'Mona' }, wa_id: from }],
          messages: [{ from: from, id: "wamid.#{SecureRandom.hex(8)}", timestamp: '1788091821', type: 'text', text: { body: text } }]
        } }
      end
      { object: 'whatsapp_business_account', entry: [{ id: 'waba-held', changes: changes }] }.with_indifferent_access
    end

    def contents = Message.where(inbox: inbox).incoming.order(:id).pluck(:content)

    it 'keeps the message, and the order of several in one payload' do
      described_class.perform_now(payload('first'))
      hold!(key)

      perform_enqueued_jobs(only: described_class) { described_class.perform_later(payload('second', 'third')) }

      expect(contents).to eq(%w[first second third])
      expect(inbox.conversations.count).to eq(1)
    end

    it 'lets other customers of the same payload through at once, and an account event happens once' do
      hold!(key)
      event = { field: 'account_update', value: { event: 'ACCOUNT_RESTRICTION' } }
      batch = payload('from the held one', 'and again')
      batch[:entry][0][:changes].push(event, *payload('new here', from: '201200009002')[:entry][0][:changes])
      events = 0
      allow(Omni::WhatsappAccountEventHandler).to receive(:handle_change!) { events += 1 }

      expect { described_class.perform_now(batch) }.to have_enqueued_job(described_class).exactly(:once)
      expect(contents).to eq(['new here'])

      Redis::Alfred.delete(key)
      perform_enqueued_jobs(only: described_class)
      expect(contents).to eq(['new here', 'from the held one', 'and again'])
      expect(events).to eq(1)
    end

    def failing_on(*texts)
      allow_any_instance_of(Whatsapp::IncomingMessageWhatsappCloudService).to receive(:create_regular_message)
        .and_wrap_original do |original, message|
          raise 'broken file' if texts.include?(message.dig(:text, :body))

          original.call(message)
        end
    end

    it 'gives the held customer all tries when the message of another one always fails' do
      described_class.perform_now(payload('first'))
      hold!(key)
      failing_on('broken')
      batch = payload('broken', from: '201200009002')
      batch[:entry][0][:changes].concat(payload('held')[:entry][0][:changes])

      # A retry of the lock, not the end of the job.
      expect { described_class.perform_now(batch) }.to have_enqueued_job(described_class).with(batch)
      expect { described_class.new.process_without_lock(batch) }.to have_enqueued_job(described_class).exactly(:once)
      expect(contents).to eq(%w[first held])
    end

    it 'does not hold back the next message of a customer whose earlier one is broken' do
      failing_on('broken')
      expect { described_class.perform_now(payload('broken', 'fine')) }.to have_enqueued_job(described_class).exactly(:once)
      expect(contents).to eq(['fine'])
    end

    it 'goes without the lock only for the customer whose lock is held' do
      hold!(key)
      batch = payload('held')
      batch[:entry][0][:changes].concat(payload('new here', from: '201200009002')[:entry][0][:changes])

      described_class.new.process_without_lock(batch)
      expect(contents).to eq(['new here'])
      expect(inbox.contact_inboxes.pluck(:source_id)).to eq(['201200009002'])
    end

    it 'does not open a second conversation beside the holder of the lock: the message starts again later' do
      hold!(key)
      message = payload('hello')

      expect { described_class.new.process_without_lock(message) }.to have_enqueued_job(described_class).with(message)
      expect(inbox.conversations.count).to eq(0)
      expect(inbox.contact_inboxes.count).to eq(0)

      Redis::Alfred.delete(key)
      described_class.perform_now(message)
      expect(contents).to eq(['hello'])
    end
  end

  describe Webhooks::FacebookEventsJob do
    let(:message) do
      { messaging: { sender: { id: 'psid-1' }, recipient: { id: 'page-1' }, message: { mid: 'mid-1', text: 'hello' } } }.to_json
    end
    let(:creator) { instance_double(Integrations::Facebook::MessageCreator, perform: nil) }

    before { allow(Integrations::Facebook::MessageCreator).to receive(:new).and_return(creator) }

    def open_conversation!
      allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
      page = Channel::FacebookPage.create!(account: workspace, page_id: 'page-1', user_access_token: 'demo', page_access_token: 'demo')
      inbox = Inbox.create!(account: workspace, name: 'Page', channel: page)
      contact = Contact.create!(account: workspace, name: 'Mona')
      contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: 'psid-1')
      Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox)
    end

    it 'keeps the message' do
      open_conversation!
      hold!(format(Redis::Alfred::FACEBOOK_MESSAGE_MUTEX, sender_id: 'psid-1', recipient_id: 'page-1'))
      perform_enqueued_jobs(only: described_class) { described_class.perform_later(message) }
      expect(creator).to have_received(:perform).once
    end

    it 'starts again later when the message would open a conversation beside the holder of the lock' do
      expect { described_class.new.process_without_lock(message) }.to have_enqueued_job(described_class).with(message)
      expect(creator).not_to have_received(:perform)
    end

    it 'starts again later when Meta cannot say yet whose Page it is' do
      open_conversation!
      allow(creator).to receive(:perform).and_raise(Omni::MetaAccountProof::Unproven)
      expect { described_class.new.process_without_lock(message) }.to have_enqueued_job(described_class).with(message)
    end
  end
end
