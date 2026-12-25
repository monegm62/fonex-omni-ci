# frozen_string_literal: true

module Omni
  # Asks omni-ai to transcribe one voice note (Phase 7 voice add-on). omni-ai
  # answers 202 at once and writes the transcript back later. omni-ai down
  # after three tries: the note fails as service_unavailable and the AI run
  # that waited for it goes ahead.
  class VoiceTranscriptionRequestJob < ApplicationJob
    queue_as :omni_ai

    retry_on Omni::AiServiceClient::Error, wait: 10.seconds, attempts: 3 do |job, _error|
      message = ::Message.find_by(id: job.arguments.first)
      Omni::VoiceTranscription.finalize!(message, status: 'failed', reason: 'service_unavailable') if message
    end

    def perform(message_id)
      message = ::Message.find_by(id: message_id)
      return unless message

      voice = Omni::VoiceTranscription
      attachment = voice.voice_attachment(message)
      # The switch was turned Off meanwhile: no transcript; the AI run waited for nothing.
      return voice.request_ai_run_once!(message) unless attachment && voice.switch_on?(message.account_id)
      return voice.request_ai_run_once!(message) if voice::FINAL_STATUSES.include?(voice.status(message))

      voice.mark!(message, status: 'pending', attachment_id: attachment.id) if voice.transcript(message).nil?
      Omni::AiServiceClient.new.transcribe_voice_note(account_id: message.account_id, conversation_id: message.conversation_id,
                                                      message_id: message.id, attachment_id: attachment.id)
    end
  end
end
