# frozen_string_literal: true

module Omni
  # Debounced Q3 sentiment trigger (runs 10 s after an incoming customer message,
  # only if it is still the latest customer message in an unresolved conversation).
  class SentimentRequestJob < ApplicationJob
    queue_as :omni_ai

    def perform(message_id)
      message = ::Message.find_by(id: message_id)
      return unless message&.incoming? && !message.private?
      return unless Omni::CustomerSentiment.switch_on?(message.account_id)

      conversation = message.conversation
      return if conversation.resolved?
      return if Omni::VoiceTranscription.pending?(message)
      return unless Omni::CustomerSentiment.latest_incoming_id(conversation) == message.id

      Omni::AiServiceClient.new.analyze_sentiment(
        account_id: message.account_id,
        conversation_id: conversation.id,
        last_customer_message_id: message.id
      )
    rescue Omni::AiServiceClient::Error => e
      Rails.logger.warn("[Omni::SentimentRequestJob] omni-ai unavailable for conversation #{message&.conversation_id}: #{e.class}")
    end
  end
end
