# frozen_string_literal: true

module Omni
  # Tells omni-ai to forget a deleted contact's conversations; retried while
  # omni-ai cannot take it.
  class AiForgetJob < ApplicationJob
    queue_as :omni_ai

    retry_on Omni::AiServiceClient::Error, wait: :polynomially_longer, attempts: 15

    def perform(account_id, conversation_ids, message_ids)
      Omni::AiServiceClient.new.forget(account_id: account_id, conversation_ids: conversation_ids, message_ids: message_ids)
    end
  end
end
