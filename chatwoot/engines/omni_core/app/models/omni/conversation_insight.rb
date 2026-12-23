# frozen_string_literal: true

module Omni
  # One AI-extracted sales insight per conversation (work order R7 B7).
  # Written by the Phase 7 nightly LLM extraction (Q-SALES-AI); read by
  # the Sales Insights dashboard UNION omni.sales_orders. A staff
  # correction sets corrected_by/corrected_at; the nightly run then keeps it.
  class ConversationInsight < ApplicationRecord
    self.table_name = 'omni.conversation_insights'

    # Owner decision (wayfinder #22): one outcome per conversation; a root cause only for an
    # abandoned order (exactly one there); "other" needs the customer's sentence as evidence.
    CLASSIFICATIONS = %w[confirmed_sale abandoned_order inquiry_only not_sales still_open].freeze
    ROOT_CAUSES = %w[price out_of_stock payment_issue delivery_cost delivery_time competitor no_response other].freeze
    EVIDENCE_CHARS = 500

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :corrected_by, class_name: '::User', optional: true

    validates :classification, inclusion: { in: CLASSIFICATIONS }
    validates :root_cause, inclusion: { in: ROOT_CAUSES }, if: -> { classification == 'abandoned_order' }
    validates :root_cause, absence: true, unless: -> { classification == 'abandoned_order' }
    validates :evidence, presence: true, if: -> { root_cause == 'other' }
    validates :evidence, length: { maximum: EVIDENCE_CHARS }, allow_nil: true
    validates :confidence, numericality: { greater_than_or_equal_to: 0, less_than_or_equal_to: 1 }, allow_nil: true
    validates :lead_score, numericality: { only_integer: true, in: 0..100 }, allow_nil: true
    validates :sales_value_cents, numericality: { only_integer: true, greater_than_or_equal_to: 0 }, allow_nil: true
    validates :currency, format: { with: /\A[A-Z]{3}\z/ },
                         allow_blank: true
    validates :extracted_at, presence: true
    validates :conversation_id, uniqueness: { scope: :account_id }
    validate :conversation_belongs_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    def corrected?
      corrected_at.present?
    end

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
