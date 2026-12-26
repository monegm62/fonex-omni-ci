# frozen_string_literal: true

module Omni
  # Closes a conversation in which a customer only stopped the messages (Omni::StopConversation).
  class StopConversationCloseJob < ApplicationJob
    queue_as :low

    def perform(conversation_id)
      conversation = ::Conversation.find_by(id: conversation_id)
      Omni::StopConversation.close!(conversation) if conversation
    end
  end
end
