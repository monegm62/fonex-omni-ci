# frozen_string_literal: true

module Omni
  # Voice-note transcription on the omni-core side (Phase 7 add-on, wayfinder #27).
  #
  # An incoming WhatsApp voice note, while the workspace's Voice-note
  # transcription switch is On, is sent to omni-ai in the background
  # (Omni::VoiceTranscriptionRequestJob); omni-ai writes the result back through
  # Internal::V1::VoiceNotesController. The transcript lives with the message:
  # content_attributes['omni_transcript'] = { status: pending|done|failed, text,
  # reason, engine, fallback, duration_seconds, attachment_id, updated_at }, and
  # a done text also becomes the message's content when the customer typed
  # none, so search, the AI Agent and the conversation list read it.
  #
  # The AI Agent waits for the transcript: while a note of the conversation is
  # waiting (waiting_in?), no AI run starts, whatever the customer writes after
  # it. Each note asks for the run exactly once, on its final transcript or from
  # Omni::VoiceTranscriptWatchdogJob after AI_WAIT; omni-ai hands a note that
  # still has no transcript to a person.
  module VoiceTranscription
    KEY = 'omni_transcript'
    FINAL_STATUSES = %w[done failed].freeze
    REASONS = %w[disabled privacy_blocked cloud_cap_reached engine_unavailable too_long too_large unknown_length
                 no_speech engine_rejected engine_error service_unavailable timed_out].freeze
    ENGINES = %w[cohere_nano local midad openai].freeze
    MAX_TEXT_CHARS = 20_000
    MAX_AUDIO_BYTES = 25.megabytes
    # ActiveStorage uploads the file in its own after_commit, after the message's.
    REQUEST_DELAY = 3.seconds
    AI_WAIT = 120.seconds
    # A note older than this stops holding the conversation, even if its watchdog never ran.
    HOLD_LIMIT = AI_WAIT + 10.seconds
    STALE_AFTER = 30.minutes
    AI_MARKER = '[Voice note, automatic transcript]'

    module_function

    def switch_on?(account_id)
      setting = Omni::WorkspaceSetting.find_by(account_id: account_id)
      setting.present? && setting.resolved_ai_switches[:voice_note_transcription_enabled] == true
    end

    def voice_attachment(message)
      message.attachments.find { |attachment| attachment.file_type.to_s == 'audio' }
    end

    def eligible?(message)
      message.incoming? && !message.private? && message.inbox&.channel_type == 'Channel::Whatsapp' &&
        voice_attachment(message).present? && switch_on?(message.account_id)
    end

    # The transcript is still coming (the stale watchdog ends this): Agent Assist waits.
    def pending?(message)
      message.created_at > STALE_AFTER.ago && eligible?(message) && !FINAL_STATUSES.include?(status(message))
    end

    # Pending, and the AI run has not given up on it yet.
    def waiting?(message)
      message.created_at > HOLD_LIMIT.ago && pending?(message) && !::Redis::Alfred.exists?(ai_run_key(message))
    end

    def waiting_in?(conversation, except: nil)
      conversation.messages.where(private: false, message_type: :incoming).where('messages.created_at > ?', HOLD_LIMIT.ago)
                  .where.not(id: except).includes(:attachments).any? { |message| waiting?(message) }
    end

    def transcript(message)
      value = message.content_attributes[KEY]
      value.is_a?(Hash) ? value.to_h.stringify_keys : nil
    end

    def status(message)
      transcript(message)&.fetch('status', nil)
    end

    # Called after an incoming message is committed (Omni::MessageVoiceNoteConcern).
    def start!(message)
      return unless Omni::CompanyStatus.active?(message.account_id) && eligible?(message)

      Omni::VoiceTranscriptionRequestJob.set(wait: REQUEST_DELAY).perform_later(message.id)
      Omni::VoiceTranscriptWatchdogJob.set(wait: AI_WAIT).perform_later(message.id)
    end

    # Merges attrs into the stored transcript (row lock: omni-ai and the
    # watchdog may write at once); a done text becomes the content when the
    # customer typed none. Saving broadcasts message.updated.
    # A final state is never taken back to pending, and a done one is never lost
    # (a late failure, say omni-core missed omni-ai's 202); a late done replaces failed.
    def mark!(message, attrs)
      message.with_lock do
        previous = transcript(message) || {}
        next if outdated?(previous['status'], attrs.to_h.stringify_keys['status'])

        updated = previous.merge(attrs.to_h.stringify_keys).merge('updated_at' => Time.current.iso8601)
        message.content_attributes = message.content_attributes.to_h.merge(KEY => updated)
        message.content = updated['text'] if updated['status'] == 'done' && replaceable_content?(message, previous)
        message.save!
      end
      message
    end

    def finalize!(message, attrs)
      mark!(message, attrs)
      request_ai_run_once!(message)
      schedule_sentiment(message) if status(message.reload) == 'done'
    end

    def schedule_sentiment(message)
      Omni::CustomerSentiment.schedule!(message, after_transcript: true)
    rescue StandardError => e
      Rails.logger.warn("[Omni::VoiceTranscription] sentiment schedule failed for message #{message.id}: #{e.class}")
    end

    # A transcript that never came: failed, so the bubble stops showing "Transcribing".
    def expire!(message)
      message.with_lock do
        next unless status(message) == 'pending'

        updated = transcript(message).merge('status' => 'failed', 'reason' => 'timed_out', 'updated_at' => Time.current.iso8601)
        message.content_attributes = message.content_attributes.to_h.merge(KEY => updated)
        message.save!
      end
    end

    def request_ai_run_once!(message)
      key = ai_run_key(message)
      return unless ::Redis::Alfred.set(key, '1', nx: true, ex: 1.day.to_i)

      begin
        Omni::InboundDispatcher.request!(message, after_transcript: true)
      rescue StandardError
        ::Redis::Alfred.delete(key) # not asked after all: the watchdog or a retry may ask again
        raise
      end
    end

    def ai_run_key(message)
      "omni:voice_note:ai_run:#{message.id}"
    end

    # What the AI Agent reads for a message: a transcript is marked as automatic.
    def content_for_ai(message)
      content = message.content.to_s
      data = transcript(message)
      return content unless data && data['status'] == 'done' && content.present? && content == data['text']

      "#{AI_MARKER} #{content}"
    end

    def outdated?(previous, status)
      (previous == 'done' && status != 'done') || (status == 'pending' && FINAL_STATUSES.include?(previous))
    end

    def replaceable_content?(message, previous)
      message.content.blank? || (previous['status'] == 'done' && message.content == previous['text'])
    end
  end
end
