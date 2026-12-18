# frozen_string_literal: true

module Omni
  class ConversationEvent < ApplicationRecord
    self.table_name = 'omni.conversation_events'

    EVENT_TYPES = %w[
      routed assigned manual_joined transferred_agent transferred_workgroup
      snoozed unsnoozed resolved reopened label_added label_removed
      ticket_created handover_timeout bot_handover chat_exported released
    ].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :actor_user, class_name: '::User', optional: true

    validates :event_type, presence: true, inclusion: { in: EVENT_TYPES }
    validates :summary, presence: true, length: { maximum: 255 }
    validates :occurred_at, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :chronological, -> { order(:occurred_at, :id) }
    scope :for_conversation, lambda { |account_id, conversation_id|
      where(account_id: account_id, conversation_id: conversation_id).chronological
    }

    def self.record!(account:, conversation:, event_type:, summary:, actor: nil, metadata: {}, occurred_at: Time.current)
      create!(
        account: account,
        conversation: conversation,
        actor_user: actor,
        event_type: event_type.to_s,
        summary: summary.to_s.truncate(255),
        metadata: metadata || {},
        occurred_at: occurred_at
      )
    end
  end
end
