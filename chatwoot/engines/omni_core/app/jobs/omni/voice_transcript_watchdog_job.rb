# frozen_string_literal: true

module Omni
  # Bounds the wait for a voice-note transcript (Phase 7 voice add-on):
  # 'ai_wait' (AI_WAIT after the note) lets the AI Agent answer if it has not
  # yet; 'stale' (STALE_AFTER) fails a transcript that never came.
  class VoiceTranscriptWatchdogJob < ApplicationJob
    queue_as :omni_ai

    def perform(message_id, stage = 'ai_wait')
      message = ::Message.find_by(id: message_id)
      return unless message
      return Omni::VoiceTranscription.expire!(message) if stage == 'stale'

      Omni::VoiceTranscription.request_ai_run_once!(message)
      return if Omni::VoiceTranscription::FINAL_STATUSES.include?(Omni::VoiceTranscription.status(message))

      wait = [(message.created_at + Omni::VoiceTranscription::STALE_AFTER) - Time.current, 1].max
      self.class.set(wait: wait.seconds).perform_later(message_id, 'stale')
    end
  end
end
