# frozen_string_literal: true

module Omni
  # Prepended to Message: tells the conversation that a customer message is what reopens it, so
  # routing may wait for the dispatcher. A reopen by hand has no message to dispatch.
  module MessageReopenConcern
    private

    def reopen_conversation
      conversation.reload if omni_closed_meanwhile?
      conversation.omni_reopened_by_message = true
      super
    ensure
      conversation.omni_reopened_by_message = false
    end

    # The conversation was read before the message was stored, and closed in between (the inactivity
    # sweep, a person). The shared lock waits for a close that is still being written.
    def omni_closed_meanwhile?
      incoming? && !conversation.resolved? &&
        ::Conversation.where(id: conversation_id).lock('FOR SHARE').pick(:status) == 'resolved'
    end
  end
end
