# frozen_string_literal: true

module Omni
  # Somebody answered from Meta's own app and then stopped (Omni::PersonElsewhere): the customer's last message
  # has waited long enough in business hours, so the chat waits in the queue like any other. No bot answers it.
  class ElsewhereUnansweredJob < ApplicationJob
    queue_as :medium

    LOOK_AGAIN = 15.minutes
    GIVE_UP = 7.days

    def perform(message_id)
      message = ::Message.find_by(id: message_id)
      return unless message && message.created_at > GIVE_UP.ago && unanswered?(message)

      left = Omni::PersonElsewhere::ANSWER_WITHIN - open_time(message)
      return self.class.set(wait: [left, LOOK_AGAIN].max).perform_later(message_id) if left > 5.seconds

      Omni::RoutingEngine.new(account: message.account).route_conversation!(message.conversation)
    end

    private

    # Still the customer's last message, nobody wrote after it, and nobody has the chat.
    def unanswered?(message)
      conversation = message.conversation
      return false unless conversation.open? && conversation.assignee_id.blank?
      return false if Omni::QueueEntry.for_account(message.account_id).where(conversation_id: conversation.id).active.exists?

      later = conversation.messages.where(private: false, message_type: %i[incoming outgoing])
      later.where(::Message.arel_table[:id].gt(message.id)).none?
    end

    def open_time(message)
      conversation = message.conversation
      Omni::WorkingHours.open_seconds_between(message.created_at, Time.current, account: message.account, inbox: conversation.inbox,
                                                                                workgroup: Omni::RoutingRule.workgroup_for(conversation))
    end
  end
end
