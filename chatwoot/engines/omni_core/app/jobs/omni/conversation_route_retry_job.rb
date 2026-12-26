# frozen_string_literal: true

module Omni
  class ConversationRouteRetryJob < ApplicationJob
    queue_as :default
    retry_on StandardError, wait: :polynomially_longer, attempts: 5

    def perform(account_id, conversation_id)
      account = ::Account.find_by(id: account_id)
      conversation = ::Conversation.find_by(id: conversation_id, account_id: account_id)
      return unless account && conversation&.open? && conversation.assignee_id.nil?

      Omni::RoutingEngine.new(account: account)
                         .route_conversation!(conversation, workgroup: Omni::Csat::AgentRequest.workgroup_of(conversation))
    end
  end
end
