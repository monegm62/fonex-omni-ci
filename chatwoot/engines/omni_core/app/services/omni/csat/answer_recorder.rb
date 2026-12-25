# frozen_string_literal: true

module Omni
  module Csat
    # Stores an answer where the CSAT report reads it. The last answer within 24 hours wins.
    class AnswerRecorder
      MAX_COMMENT = 1000
      # Channels with no screen of their own for the thank-you.
      THANKED_CHANNELS = %w[whatsapp facebook instagram].freeze

      def initialize(survey)
        @survey = survey
      end

      # nil: not a choice, or too late.
      def record!(choice, comment: nil, thank: false)
        rating = Omni::Csat::RATINGS[choice.to_s]
        return unless rating && @survey.created_at > Omni::Csat::ANSWER_WINDOW.ago

        response, first, changed = @survey.with_lock { store(rating, comment) }
        announce(choice.to_s) if changed
        thank! if thank && first
        response
      end

      private

      def store(rating, comment)
        response = ::CsatSurveyResponse.find_or_initialize_by(message_id: @survey.id) do |fresh|
          conversation = @survey.conversation
          fresh.account_id = @survey.account_id
          fresh.conversation = conversation
          fresh.contact_id = conversation.contact_id
          fresh.assigned_agent_id = ::User.where(id: @survey.additional_attributes&.dig('omni_csat_agent_id')).pick(:id)
        end
        first = response.new_record?
        changed = response.rating != rating
        response.rating = rating
        # The open question is asked after Not satisfied only.
        response.feedback_message = nil if rating >= 4
        response.feedback_message = comment.to_s.strip.first(MAX_COMMENT).presence if rating < 4 && !comment.nil?
        changed ||= response.feedback_message_changed?
        response.save!
        [response, first, changed]
      end

      def announce(choice)
        conversation = @survey.conversation
        Omni::ConversationEvent.record!(
          account: conversation.account, conversation: conversation, event_type: 'csat_rated',
          summary: "Customer rating: #{Omni::Csat::TEXTS['en'][choice.to_sym]}",
          metadata: { 'rating' => choice, 'message_id' => @survey.id }
        )
        Omni::Csat.refresh(conversation)
      end

      def thank!
        conversation = @survey.conversation
        return unless THANKED_CHANNELS.include?(@survey.additional_attributes&.dig('omni_csat_channel'))
        return unless ::Conversations::MessageWindowService.new(conversation, automated: true).can_reply?

        conversation.messages.create!(
          account_id: conversation.account_id, inbox_id: conversation.inbox_id, message_type: :template,
          content: Omni::Csat.texts(Omni::Csat.locale_of(@survey))[:thanks], content_attributes: { 'omni_automated' => true }
        )
      end
    end
  end
end
