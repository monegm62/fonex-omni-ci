# frozen_string_literal: true

module Omni
  module Csat
    # A customer who is not satisfied asks for an agent. Their press is stored as their message in the
    # conversation the survey is about, so that Chatwoot opens it again the way any message does; a new
    # conversation (what WhatsApp gets after a resolve) would hide the history from the agent.
    module AgentRequest
      EVENT = 'reopened'
      REASON = 'asked_for_person'
      CHOICE = 'agent'

      module_function

      def enabled?(account_id)
        Omni::WorkspaceSetting.exists?(account_id: account_id, csat_survey_enabled: true, csat_agent_request_enabled: true)
      end

      # May the customer of this survey ask now?
      def open?(survey)
        rating = survey.csat_survey_response&.rating
        return false unless rating && rating < 4 && survey.created_at > Omni::Csat::ANSWER_WINDOW.ago

        conversation = survey.conversation
        conversation.resolved? && conversation.contact.present? && !conversation.contact.blocked? &&
          !already_done?(conversation) && enabled?(survey.account_id)
      end

      # false: not now; the caller says so, or takes the press as an ordinary message.
      def call(survey, source_id: nil)
        conversation = survey.conversation
        conversation.with_lock do
          # The second of two presses: the first one did it.
          next true if already_done?(conversation)
          next false unless open?(survey)

          # Before the message: whoever reads the message must already see that a person was asked for.
          Omni::ConversationEvent.record!(
            account: conversation.account, conversation: conversation, event_type: EVENT,
            summary: 'The customer asked for a person',
            metadata: { 'reason' => REASON, 'message_id' => survey.id, 'agent_id' => survey.csat_survey_response.assigned_agent_id }.compact
          )
          conversation.messages.create!(
            account_id: conversation.account_id, inbox_id: conversation.inbox_id, message_type: :incoming,
            sender: conversation.contact, source_id: source_id,
            content: Omni::Csat.texts(Omni::Csat.locale_of(survey))[:agent], content_attributes: thread_of(conversation)
          )
          true
        end
      end

      def asked?(conversation)
        holds?(*session(conversation))
      end

      # Asked for since it was closed. A resolve can leave no event of ours, and the reopening comes only after the
      # commit, so for a closed conversation the time of closing decides.
      def already_done?(conversation)
        last = requests(*session(conversation)).maximum(:occurred_at)
        last.present? && (!conversation.resolved? || conversation.status_changed_at.nil? || last > conversation.status_changed_at)
      end

      # The next e-mail to the customer answers the last message that came in: the press keeps that thread.
      def thread_of(conversation)
        id = conversation.messages.incoming.reorder(id: :desc).limit(20)
                         .filter_map { |message| message.content_attributes.dig('email', 'message_id') }.first
        id ? { 'email' => { 'message_id' => id } } : {}
      end

      # The events of a conversation, and its last resolve.
      def session(conversation)
        [Omni::ConversationOwner.events(conversation), Omni::ConversationOwner.last_resolved_at(conversation)]
      end

      # No bot answers from the request until the next resolve. events: those of one conversation.
      def holds?(events, resolved_at) = requests(events, resolved_at).exists?

      def requests(events, resolved_at)
        asked = events.where(event_type: EVENT).where("metadata->>'reason' = ?", REASON)
        resolved_at ? asked.where(Omni::ConversationEvent.arel_table[:occurred_at].gt(resolved_at)) : asked
      end

      # Who was rated badly: routing gives the conversation to others, they may take it by hand.
      def rated_agent_id(conversation)
        requests(*session(conversation)).order(:id).last&.metadata&.dig('agent_id')
      end

      # Only as the chat opens again after its resolve: one they took by hand and snoozed stays with them.
      def takes_from_assignee?(conversation, prev_status)
        prev_status == 'resolved' && rated_agent_id(conversation) == conversation.assignee_id
      end

      # The workgroup the conversation was in. The rule of the channel may name another one.
      def workgroup_of(conversation)
        return unless conversation.team_id && asked?(conversation)

        Omni::Workgroup.for_account(conversation.account_id).find_by(chatwoot_team_id: conversation.team_id)
      end
    end
  end
end
