# frozen_string_literal: true

module Omni
  # One AI-extracted sales insight per conversation (work order R7 B7).
  # Written by the Phase 7 nightly LLM extraction (Q-SALES-AI); read by
  # the Sales Insights dashboard UNION omni.sales_orders.
  class ConversationInsight < ApplicationRecord
    self.table_name = 'omni.conversation_insights'

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'

    validates :classification, presence: true, length: { maximum: 120 }
    validates :root_cause, length: { maximum: 120 }, allow_blank: true
    validates :lead_score, numericality: { only_integer: true, in: 0..100 }, allow_nil: true
    validates :sales_value_cents, numericality: { only_integer: true, greater_than_or_equal_to: 0 }, allow_nil: true
    validates :currency, format: { with: /\A[A-Z]{3}\z/ },
                         allow_blank: true
    validates :extracted_at, presence: true
    validates :conversation_id, uniqueness: { scope: :account_id }
    validate :conversation_belongs_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    private

    # Tenant isolation: an insight may only point at a conversation of
    # its own account.
    def conversation_belongs_to_account
      return if conversation_id.blank? || account_id.blank?
      return if ::Conversation.exists?(id: conversation_id, account_id: account_id)

      errors.add(:conversation_id, 'must belong to the same account')
    end
  end
end
