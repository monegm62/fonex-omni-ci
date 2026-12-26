# frozen_string_literal: true

module Omni
  class SlaConversation < ApplicationRecord
    self.table_name = 'omni.sla_conversations'

    scope :late, ->(now = Time.current) { where(arel_table[:due_at].lteq(now)) }
    scope :due_soon, ->(now = Time.current) { where(arel_table[:warn_at].lteq(now)).where(arel_table[:due_at].gt(now)) }

    # A clock starts and stops after the message was announced.
    after_commit :tell_lists, on: %i[create update]

    def targets
      Omni::SlaTarget.where(conversation_id: conversation_id)
    end

    # What the screens show: the open target that is due first, else "paused".
    def refresh_summary!
      open = resolved_at ? [] : targets.open.to_a
      nearest = open.select(&:due_at).min_by(&:due_at)
      answer = open.find { |t| t.kind != 'resolution' }
      update!(kind: (nearest || open.first)&.kind, due_at: nearest&.due_at, warn_at: nearest&.warn_at,
              answer_due_at: answer&.due_at, paused: nearest.nil? && open.any?)
    end

    def serialize
      return nil unless kind

      { policy: terms['name'], kind: kind, paused: paused, due_at: due_at&.iso8601, warn_at: warn_at&.iso8601,
        answer_due_at: answer_due_at&.iso8601 }
    end

    private

    def tell_lists
      return unless previous_changes.keys.intersect?(%w[kind due_at warn_at answer_due_at paused])

      conversation = ::Conversation.find_by(id: conversation_id, account_id: account_id)
      Omni::LiveInbox.tell!(conversation) if conversation
    end
  end
end
