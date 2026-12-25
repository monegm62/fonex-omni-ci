# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # omni-ai reads the last 6 public customer messages of a conversation for Q3 sentiment
      # and writes back the validated classification. No notes, whispers, or agent messages
      # ever leave omni-core through this endpoint.
      class SentimentConversationsController < BaseController
        def show
          conversation = find_conversation!
          render json: {
            conversation_id: conversation.id,
            inbox_id: conversation.inbox_id,
            status: conversation.status,
            transcript_pending: Omni::CustomerSentiment.transcript_pending?(conversation),
            messages: Omni::CustomerSentiment.messages_for_ai(conversation)
          }
        end

        def update
          conversation = find_conversation!
          applied = Omni::CustomerSentiment.apply_ai_result!(
            conversation,
            message_id: params[:last_customer_message_id],
            sentiment: params[:sentiment],
            evidence_message_ids: params[:evidence_message_ids]
          )
          render json: { ok: true, applied: applied }
        end

        private

        def find_conversation!
          ::Conversation.omni_not_erased.where(account_id: service_account_id).find(params[:conversation_id])
        end
      end
    end
  end
end
