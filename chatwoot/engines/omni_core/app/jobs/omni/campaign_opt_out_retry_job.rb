# frozen_string_literal: true

module Omni
  # Records an opt-out that failed to save while its message was stored. Takes the message id only, and is
  # safe to run again: the handler adds what is missing.
  class CampaignOptOutRetryJob < ApplicationJob
    queue_as :low
    retry_on StandardError, wait: :polynomially_longer, attempts: 10

    def perform(message_id)
      message = ::Message.find_by(id: message_id)
      Omni::CampaignKeywordOptOutHandler.handle!(message) if message
    end
  end
end
