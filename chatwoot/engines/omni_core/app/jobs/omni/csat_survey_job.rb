# frozen_string_literal: true

module Omni
  class CsatSurveyJob < ApplicationJob
    queue_as :default

    def perform(conversation_id, resolver_id)
      conversation = ::Conversation.find_by(id: conversation_id)
      Omni::Csat::SurveySender.new(conversation, ::User.find_by(id: resolver_id)).call if conversation
    end
  end
end
