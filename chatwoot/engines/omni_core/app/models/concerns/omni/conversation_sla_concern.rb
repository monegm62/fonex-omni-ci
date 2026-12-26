# frozen_string_literal: true

module Omni
  # A conversation's holder, status, workgroup or priority moves its SLA clock.
  module ConversationSlaConcern
    extend ActiveSupport::Concern

    WATCHED = %w[status assignee_id assignee_agent_bot_id team_id priority].freeze

    included do
      after_commit(on: :update) { Omni::Sla.sync(self) if previous_changes.keys.intersect?(WATCHED) }
      after_destroy do
        Omni::SlaConversation.where(conversation_id: id).delete_all
        Omni::SlaTarget.open.where(conversation_id: id).delete_all
      end
    end
  end
end
