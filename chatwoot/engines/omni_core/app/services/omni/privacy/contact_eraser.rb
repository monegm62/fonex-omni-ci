# frozen_string_literal: true

module Omni
  module Privacy
    # Erases one contact. Every step can run again: it looks for what is left. The rows the reports count stay,
    # with their ids, dates and states. The order matters: `identity` first, so that whatever the customer or a
    # late job sends from then on finds no contact and makes a new one.
    class ContactEraser
      STEPS = %w[identity conversations messages comments tickets records marketing webhooks omni-flows omni-ai].freeze

      # `pace` is told after every part of the work (Omni::Privacy::Pace). `final`: the last look.
      def initialize(request, pace:, final:)
        @request = request
        @account = request.account
        @contact_id = request.subject_id
        @pace = pace
        @final = final
      end

      def run(step)
        case step
        when 'identity' then ContactIdentityStep.new(@request).call
        when 'conversations' then ConversationSteps.new(context, @pace, final: @final).close_and_empty
        when 'messages' then ConversationSteps.new(context, @pace, final: @final).empty_messages
        when 'comments' then ConversationSteps.new(context, @pace).empty_comments
        when 'tickets' then RecordSteps.new(context, @pace).tickets
        when 'records' then RecordSteps.new(context, @pace).call
        when 'marketing' then MarketingStep.new(context, @pace, final: @final).call
        when 'webhooks' then WebhookStep.new(context, @pace).call
        when 'omni-flows', 'omni-ai' then RemoteSteps.new(context, @pace).public_send(step.delete_prefix('omni-'))
        end
      end

      private

      def context
        @context ||= ErasedContact.new(@request)
      end
    end
  end
end
