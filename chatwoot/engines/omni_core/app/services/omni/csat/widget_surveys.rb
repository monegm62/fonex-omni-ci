# frozen_string_literal: true

module Omni
  module Csat
    # The web chat's side of the survey, mixed into Omni::WidgetSessionService.
    module WidgetSurveys
      # With nothing open, a resolved conversation whose survey can still be answered stays on screen.
      def conversation_to_show(contact_inbox)
        find_open_conversation(contact_inbox) ||
          surveys(contact_inbox).where('messages.created_at > ?', Omni::Csat::ANSWER_WINDOW.ago).reorder(:id).last&.conversation
      end

      def find_survey(contact_inbox, message_id)
        message = surveys(contact_inbox).find_by(id: message_id)
        message if message && Omni::Csat.survey?(message)
      end

      private

      def surveys(contact_inbox)
        ::Message.input_csat.joins(:conversation)
                 .where(account_id: @channel_config.account_id, inbox_id: @channel_config.inbox_id, private: false,
                        conversations: { contact_inbox_id: contact_inbox.id })
      end

      def survey_fields(msg)
        return {} unless Omni::Csat.survey?(msg)

        response = msg.csat_survey_response
        {
          content_type: msg.content_type,
          csat: {
            open: msg.created_at > Omni::Csat::ANSWER_WINDOW.ago,
            rating: response && (response.rating >= 4 ? 'satisfied' : 'not_satisfied'),
            comment: response&.feedback_message,
            agent: Omni::Csat::AgentRequest.open?(msg)
          }
        }
      end
    end
  end
end
