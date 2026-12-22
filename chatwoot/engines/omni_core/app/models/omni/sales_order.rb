# frozen_string_literal: true

module Omni
  class SalesOrder < ApplicationRecord
    self.table_name = 'omni.sales_orders'

    STATUSES = %w[pending confirmed paid cancelled refunded].freeze
    CONVERTED_STATUSES = %w[confirmed paid].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation', optional: true
    belongs_to :contact, class_name: '::Contact', optional: true
    belongs_to :inbox, class_name: '::Inbox', optional: true
    belongs_to :agent, class_name: '::User', optional: true

    validates :external_order_id, presence: true, length: { maximum: 120 },
                                  uniqueness: { scope: %i[account_id source_platform] }
    validates :source_platform, presence: true, length: { maximum: 60 }
    validates :status, presence: true, inclusion: { in: STATUSES }
    validates :currency, presence: true, format: { with: /\A[A-Z]{3}\z/, message: 'must be a 3-letter ISO-4217 code' }
    validates :amount_cents, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :ordered_at, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
  end
end
