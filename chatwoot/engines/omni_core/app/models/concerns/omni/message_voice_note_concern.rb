# frozen_string_literal: true

module Omni
  # Incoming WhatsApp voice note → transcription in the background (Phase 7
  # voice add-on). Only enqueues jobs; never calls omni-ai on the webhook thread.
  module MessageVoiceNoteConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_voice_note_start
    end

    private

    def omni_voice_note_start
      Omni::VoiceTranscription.start!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageVoiceNoteConcern] transcription request failed for message #{id}: #{e.class}")
      omni_release_ai_run
    end

    # The AI run was held for this transcript: never leave the customer without it.
    def omni_release_ai_run
      return unless incoming? && Omni::VoiceTranscription.voice_attachment(self)

      Omni::VoiceTranscription.request_ai_run_once!(self)
    rescue StandardError
      # Redis itself may be what failed: ask directly.
      Omni::AiChannelRuntime.request_run!(self, after_transcript: true)
    end
  end
end
