# frozen_string_literal: true

module Omni
  # Prepended to Message: tells the conversation that a customer message is what reopens it, so
  # routing may wait for the dispatcher. A reopen by hand has no message to dispatch.
  module MessageReopenConcern
    private

    def reopen_conversation
      conversation.omni_reopened_by_message = true
      super
    ensure
      conversation.omni_reopened_by_message = false
    end
  end
end
