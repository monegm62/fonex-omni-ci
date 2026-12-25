# frozen_string_literal: true

module Omni
  # SLA policies. THE CLOCK RULES (each has a test in spec/services/omni/sla_clock_spec.rb):
  # - Nothing runs while the workspace switch is Off. Comment channels never get a clock.
  # - A conversation gets its policy at the customer's first message: the first policy, in list
  #   order, that matches channel, workgroup, priority and contact tags. The policy's terms are copied
  #   onto the conversation; editing the policy later does not reach it. It is chosen again only when
  #   the conversation is transferred or its priority changes, and time already used still counts.
  # - First response: from the customer's first message to the first message a person sends the
  #   customer. A bot's or AI Agent's message never counts. Where a person wrote first, the customer's
  #   messages are timed as next response.
  # - Next response: from the customer's first unanswered message to the person's answer.
  # - Resolution: from the customer's first message until resolved. A reopened conversation starts a new one.
  # - A response still waiting when the conversation is resolved: a miss if late, else not counted.
  # - The clock stops while the conversation is snoozed or a bot holds it, and, with Business hours on,
  #   outside the hours of the workgroup, else of the workspace (else round the clock). Weekly hours only:
  #   they have no holidays.
  # - A target already late stays late: nothing pauses or moves it.
  # - A change of hours or time zone moves the due time of running business-hours clocks only.
  module Sla
    module_function

    def install!
      ::Message.prepend(Omni::MessageSlaConcern) unless ::Message < Omni::MessageSlaConcern
      ::Conversation.include(Omni::ConversationSlaConcern) unless ::Conversation < Omni::ConversationSlaConcern
    end

    def enabled?(account_id)
      Omni::WorkspaceSetting.where(account_id: account_id, sla_enabled: true).exists?
    end

    def on_message(message)
      return if message.private? || !(message.incoming? || message.outgoing?)
      return unless enabled?(message.account_id)

      guard(message.conversation_id) { Omni::Sla::Clock.new(message.conversation).call(message: message) }
    end

    # Something about the conversation changed (status, holder, workgroup, priority).
    def sync(conversation, rematch: false)
      return unless enabled?(conversation.account_id)
      return unless Omni::SlaConversation.exists?(conversation_id: conversation.id)

      guard(conversation.id) { Omni::Sla::Clock.new(conversation).call(rematch: rematch) }
    end

    # A clock must never break a message or a conversation update.
    def guard(conversation_id)
      yield
    rescue StandardError => e
      Rails.logger.error("[Omni::Sla] clock failed for conversation #{conversation_id}: #{e.class}")
      raise if Rails.env.test?
    end

    # Turned Off: every open clock is dropped, so nothing turns late behind the switch.
    def stop_all!(account_id)
      Omni::SlaTarget.open.where(account_id: account_id, breached_at: nil)
                     .update_all(state: 'cancelled', due_at: nil, warn_at: nil, updated_at: Time.current)
      Omni::SlaConversation.where(account_id: account_id).delete_all
      Omni::SlaTarget.open.where(account_id: account_id)
                     .update_all(state: 'missed', completed_at: Time.current, updated_at: Time.current)
    end
  end
end
