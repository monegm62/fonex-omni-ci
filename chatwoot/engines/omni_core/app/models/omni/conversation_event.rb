# frozen_string_literal: true

module Omni
  class ConversationEvent < ApplicationRecord
    self.table_name = 'omni.conversation_events'

    EVENT_TYPES = %w[
      routed assigned manual_joined transferred_agent transferred_workgroup
      snoozed unsnoozed resolved reopened label_added label_removed
      priority_changed ticket_created handover_timeout bot_handover chat_exported released campaign_opt_out campaign_reply
      automation_dispatch inactivity_warning out_of_hours_replied csat_rated csat_not_sent answered_elsewhere
    ].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :actor_user, class_name: '::User', optional: true

    validates :event_type, presence: true, inclusion: { in: EVENT_TYPES }
    validates :summary, presence: true, length: { maximum: 255 }
    validates :occurred_at, presence: true

    # Every bot handover, by a flow or an AI Agent, passes here.
    after_create_commit :announce_bot_handover, if: -> { event_type == 'bot_handover' }

    # Who holds the conversation changed: its SLA clock runs only for people.
    after_create_commit -> { Omni::Sla.sync(conversation) }, if: -> { %w[bot_handover automation_dispatch].include?(event_type) }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :chronological, -> { order(:occurred_at, :id) }
    scope :for_conversation, lambda { |account_id, conversation_id|
      where(account_id: account_id, conversation_id: conversation_id).chronological
    }

    # Of the lines the open conversation shows between its messages.
    def self.last_shown_id(conversation)
      for_account(conversation.account_id).where(conversation_id: conversation.id).where.not(event_type: 'automation_dispatch').maximum(:id)
    end

    # `actor` is a ::User, or an Omni::AiActor (Phase 7 S6) that has no user row:
    # its name and ids go into the metadata instead of actor_user_id.
    def self.record!(account:, conversation:, event_type:, summary:, actor: nil, metadata: {}, occurred_at: Time.current)
      metadata ||= {}
      metadata = metadata.merge(actor.audit_metadata) if actor.is_a?(Omni::AiActor)
      create!(
        account: account,
        conversation: conversation,
        actor_user: actor.is_a?(::User) ? actor : nil,
        event_type: event_type.to_s,
        summary: summary.to_s.truncate(255),
        metadata: metadata,
        occurred_at: occurred_at
      )
    end

    private

    def announce_bot_handover
      Omni::FlowEvents.emit(conversation, 'bot_handover', event_id: "bot_handover:#{id}")
      # Stays silent when a live out-of-hours flow serves the channel.
      Omni::OutOfHoursReplyService.maybe_send!(conversation, reason: :handover)
      timeout = Omni::FlowWorkspace.where(account_id: account_id, active: true).pick(:handover_timeout_sec).to_i
      entry = timeout.positive? && Omni::QueueEntry.for_account(account_id).active.find_by(conversation_id: conversation_id)
      Omni::FlowHandoverTimeoutJob.set(wait: timeout.seconds).perform_later(account_id, entry.id) if entry
    rescue StandardError => e
      Rails.logger.error("[Omni::ConversationEvent] bot_handover follow-up failed for #{conversation_id}: #{e.class}")
    end
  end
end
