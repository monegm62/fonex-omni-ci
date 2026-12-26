# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # GET /api/omni/internal/v1/ai_customers/:conversation_id: omni-ai asks who the customer is
      # before a tool of the AI Agent runs.
      class AiCustomersController < BaseController
        def show
          conversation = ::Conversation.find_by!(account_id: service_account_id, id: params[:conversation_id])
          render json: Omni::AiCustomerIdentity.new(conversation).to_h
        end
      end
    end
  end
end
