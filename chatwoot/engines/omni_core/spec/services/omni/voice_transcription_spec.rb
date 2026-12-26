# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec::Matchers.define_negated_matcher :not_have_enqueued_job, :have_enqueued_job

# Phase 7 voice add-on (wayfinder #27): an incoming WhatsApp voice note, while
# the workspace's Voice-note transcription switch is On, is sent to omni-ai in
# the background; the AI Agent waits for its transcript (at most AI_WAIT); the
# transcript is stored with the message (content_attributes + content).
RSpec.describe Omni::VoiceTranscription do
  # Before the let! below, which creates the WhatsApp channel.
  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:workspace) { Account.create!(name: 'Acme Voice Notes') }
  let(:ai_url) { 'http://omni-ai.test' }
  let!(:wa_inbox) do
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: '+15550109077', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-token', 'phone_number_id' => '10077',
                         'business_account_id' => '20077', 'app_secret' => 'demo-meta-app-secret' }
    )
    Inbox.create!(account: workspace, name: 'Voice WA', channel: channel)
  end
  let!(:web_inbox) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Voice Web', tag: 'voice_web' }).inbox
  end

  around do |example|
    with_modified_env(OMNI_SERVICE_TOKEN_SECRET: 'voice-spec-secret', OMNI_AI_ENABLED: 'true', OMNI_AI_URL: ai_url) { example.run }
  end

  def switch_on!(on: true)
    Omni::WorkspaceSetting.find_or_initialize_by(account_id: workspace.id).update!(voice_note_transcription_enabled: on)
  end

  def conversation_in(inbox)
    # Counted, not random: two equal random numbers failed this spec in CI.
    serial = Contact.where(account: workspace).count
    contact = Contact.create!(account: workspace, name: 'Voice Fake', phone_number: "+1555010#{1000 + serial}")
    # WhatsApp source ids are phone digits.
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: (100_000_000_000 + serial).to_s)
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
  end

  def voice_message!(inbox: wa_inbox, content: nil, type: :incoming, private: false, file_type: :audio)
    conversation = conversation_in(inbox)
    message = conversation.messages.new(account: workspace, inbox: inbox, message_type: type, private: private, content: content,
                                        sender: type == :incoming ? conversation.contact : nil)
    message.attachments.new(account_id: workspace.id, file_type: file_type,
                            file: { io: StringIO.new('OggS-fake-voice'), filename: 'voice.ogg', content_type: 'audio/ogg' })
    message.save!
    message
  end

  describe '.eligible?' do
    it 'is true only for an incoming, public WhatsApp audio message while the switch is On' do
      switch_on!
      expect(described_class.eligible?(voice_message!)).to be(true)
      expect(described_class.eligible?(voice_message!(type: :outgoing))).to be(false)
      expect(described_class.eligible?(voice_message!(private: true))).to be(false)
      expect(described_class.eligible?(voice_message!(inbox: web_inbox))).to be(false)
      expect(described_class.eligible?(voice_message!(file_type: :image))).to be(false)
    end

    it 'is false while the switch is Off or never saved' do
      expect(described_class.eligible?(voice_message!)).to be(false)
      switch_on!(on: false)
      expect(described_class.eligible?(voice_message!)).to be(false)
    end
  end

  describe 'a new voice note' do
    it 'queues the request and the watchdog, and holds the AI run' do
      switch_on!
      expect { voice_message! }
        .to have_enqueued_job(Omni::VoiceTranscriptionRequestJob)
        .and have_enqueued_job(Omni::VoiceTranscriptWatchdogJob)
        .and(not_have_enqueued_job(Omni::AiReplyJob))
    end

    it 'leaves everything as before while the switch is Off' do
      expect { voice_message! }
        .to have_enqueued_job(Omni::AiReplyJob)
        .and(not_have_enqueued_job(Omni::VoiceTranscriptionRequestJob))
    end
  end

  describe 'a waiting note holds the conversation' do
    before { switch_on! }

    def text_after(message, text = 'please hurry')
      message.conversation.messages.create!(account: workspace, inbox: message.inbox, sender: message.conversation.contact,
                                            message_type: :incoming, content: text)
    end

    it 'starts no AI run for text sent after it' do
      message = voice_message!
      expect { text_after(message) }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect { described_class.finalize!(message, status: 'done', text: 'cancel it') }.to have_enqueued_job(Omni::AiReplyJob)
    end

    it 'waits for the last of several notes' do
      first = voice_message!
      second = first.conversation.messages.new(account: workspace, inbox: first.inbox, message_type: :incoming,
                                               sender: first.conversation.contact)
      second.attachments.new(account_id: workspace.id, file_type: :audio,
                             file: { io: StringIO.new('OggS-fake'), filename: 'two.ogg', content_type: 'audio/ogg' })
      second.save!

      expect { described_class.finalize!(first, status: 'done', text: 'one') }.not_to have_enqueued_job(Omni::AiReplyJob)
      expect { described_class.finalize!(second, status: 'failed', reason: 'too_long') }.to have_enqueued_job(Omni::AiReplyJob)
    end

    it 'asks no second run when the transcript comes after the watchdog released the note' do
      message = voice_message!
      expect { Omni::VoiceTranscriptWatchdogJob.perform_now(message.id) }.to have_enqueued_job(Omni::AiReplyJob)
      expect { described_class.finalize!(message, status: 'done', text: 'late') }.not_to have_enqueued_job(Omni::AiReplyJob)
    end

    it 'stops holding once the note is too old, even without a watchdog' do
      message = voice_message!
      travel_to(described_class::HOLD_LIMIT.from_now + 1.second) do
        expect(described_class.waiting_in?(message.conversation)).to be(false)
      end
    end
  end

  describe '.finalize!' do
    it 'stores a done transcript with the message, as its text when the customer sent none' do
      switch_on!
      message = voice_message!
      described_class.mark!(message, status: 'pending', attachment_id: message.attachments.first.id)

      expect { described_class.finalize!(message, status: 'done', text: 'عايز أرجّع الأوردر', engine: 'local', duration_seconds: 12) }
        .to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, message.conversation_id)

      message.reload
      expect(message.content).to eq('عايز أرجّع الأوردر')
      expect(message.content_attributes['omni_transcript']).to include(
        'status' => 'done', 'text' => 'عايز أرجّع الأوردر', 'engine' => 'local', 'duration_seconds' => 12
      )
    end

    it 'never overwrites text the customer typed' do
      message = voice_message!(content: 'caption from the customer')
      described_class.finalize!(message, status: 'done', text: 'spoken words')
      expect(message.reload.content).to eq('caption from the customer')
      expect(message.content_attributes['omni_transcript']['text']).to eq('spoken words')
    end

    it 'keeps a failed transcript out of the message text' do
      message = voice_message!
      described_class.finalize!(message, status: 'failed', reason: 'too_long')
      expect(message.reload.content).to be_nil
      expect(message.content_attributes['omni_transcript']).to include('status' => 'failed', 'reason' => 'too_long')
    end

    it 'broadcasts the change to the open conversation' do
      message = voice_message!
      expect(Rails.configuration.dispatcher).to receive(:dispatch)
        .with(Events::Types::MESSAGE_UPDATED, anything, hash_including(message: message)).at_least(:once)
      described_class.finalize!(message, status: 'done', text: 'hello')
    end

    it 'never loses a done transcript to a late failure or a late pending' do
      message = voice_message!
      described_class.finalize!(message, status: 'done', text: 'hello')
      described_class.finalize!(message, status: 'failed', reason: 'service_unavailable')
      described_class.mark!(message, status: 'pending')
      expect(message.reload.content_attributes['omni_transcript']).to include('status' => 'done', 'text' => 'hello')
    end

    it 'lets a late done replace a failure' do
      message = voice_message!
      described_class.finalize!(message, status: 'failed', reason: 'timed_out')
      described_class.finalize!(message, status: 'done', text: 'hello')
      expect(message.reload.content).to eq('hello')
    end

    it 'can ask for the AI run again when asking failed' do
      message = voice_message!
      allow(Omni::AiChannelRuntime).to receive(:request_run!).and_raise(Redis::CannotConnectError)
      expect { described_class.request_ai_run_once!(message) }.to raise_error(Redis::CannotConnectError)
      allow(Omni::AiChannelRuntime).to receive(:request_run!).and_call_original
      expect { described_class.request_ai_run_once!(message) }.to have_enqueued_job(Omni::AiReplyJob)
    end

    it 'asks for the AI run only once, whichever comes first' do
      message = voice_message!
      expect do
        described_class.finalize!(message, status: 'done', text: 'one')
        described_class.request_ai_run_once!(message)
        described_class.finalize!(message, status: 'done', text: 'two')
      end.to have_enqueued_job(Omni::AiReplyJob).exactly(:once)
    end
  end

  it 'keeps message bodies out of the job log' do
    [ActionCableBroadcastJob, EventDispatcherJob, HookJob, WebhookJob].each do |job|
      expect(job.log_arguments?).to be(false), job.name
    end
  end

  describe 'the AI Agent reads the transcript' do
    it 'sends the transcript, marked as automatic, for a voice note' do
      message = voice_message!
      described_class.finalize!(message, status: 'done', text: 'عايز أرجّع الأوردر')
      expect(described_class.content_for_ai(message.reload)).to eq('[Voice note, automatic transcript] عايز أرجّع الأوردر')
    end

    it 'sends the typed text unchanged' do
      message = voice_message!(content: 'typed')
      expect(described_class.content_for_ai(message)).to eq('typed')
    end
  end

  describe Omni::VoiceTranscriptionRequestJob do
    it 'marks the note pending and asks omni-ai to transcribe it' do
      switch_on!
      message = voice_message!
      stub = stub_request(:post, "#{ai_url}/v1/runtime/voice-notes")
             .with(body: hash_including('message_id' => message.id, 'attachment_id' => message.attachments.first.id))
             .to_return(status: 202, body: { status: 'pending' }.to_json)

      described_class.perform_now(message.id)

      expect(stub).to have_been_requested
      expect(message.reload.content_attributes['omni_transcript']).to include('status' => 'pending')
    end

    it 'fails the note as service_unavailable when omni-ai never answers' do
      switch_on!
      message = voice_message!
      stub_request(:post, "#{ai_url}/v1/runtime/voice-notes").to_return(status: 503)

      # Only the request job and its retries run here; the AI run it releases stays queued.
      expect { perform_enqueued_jobs(only: described_class) { described_class.perform_later(message.id) } }
        .to have_enqueued_job(Omni::AiReplyJob).with(workspace.id, message.conversation_id)

      expect(message.reload.content_attributes['omni_transcript']).to include('status' => 'failed', 'reason' => 'service_unavailable')
    end

    it 'does not ask omni-ai again once the note has a final transcript' do
      switch_on!
      message = voice_message!
      Omni::VoiceTranscription.finalize!(message, status: 'done', text: 'hello')
      described_class.perform_now(message.id)
      expect(a_request(:post, "#{ai_url}/v1/runtime/voice-notes")).not_to have_been_made
    end

    it 'does nothing but release the AI run when the switch was turned Off meanwhile' do
      message = voice_message!
      expect { described_class.perform_now(message.id) }.to have_enqueued_job(Omni::AiReplyJob)
      expect(message.reload.content_attributes['omni_transcript']).to be_nil
    end
  end

  describe Omni::VoiceTranscriptWatchdogJob do
    it 'lets the AI answer after the wait, then expires a transcript that never came' do
      switch_on!
      message = voice_message!
      Omni::VoiceTranscription.mark!(message, status: 'pending')

      expect { described_class.perform_now(message.id) }
        .to have_enqueued_job(Omni::AiReplyJob)
        .and have_enqueued_job(described_class).with(message.id, 'stale')

      described_class.perform_now(message.id, 'stale')
      expect(message.reload.content_attributes['omni_transcript']).to include('status' => 'failed', 'reason' => 'timed_out')
    end

    it 'leaves a finished transcript alone' do
      message = voice_message!
      Omni::VoiceTranscription.finalize!(message, status: 'done', text: 'hello')
      expect { described_class.perform_now(message.id) }.not_to have_enqueued_job(described_class)
      described_class.perform_now(message.id, 'stale')
      expect(message.reload.content_attributes['omni_transcript']['status']).to eq('done')
    end
  end
end
