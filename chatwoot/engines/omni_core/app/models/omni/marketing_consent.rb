# frozen_string_literal: true

module Omni
  # Stores proof of consent without raw phone numbers. Intentionally excluded
  # from campaign retention purges so evidence survives past campaign expiry.
  class MarketingConsent < ApplicationRecord
    self.table_name = 'omni.marketing_consents'

    CATEGORIES = %w[MARKETING UTILITY].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :creator, class_name: '::User', foreign_key: :created_by, optional: true

    validates :phone_hmac, presence: true
    validates :category, inclusion: { in: CATEGORIES }
    validates :source, presence: true, length: { maximum: 64 }
    validates :given_at, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, -> { where(withdrawn_at: nil) }

    def self.withdraw_for_phone!(account_id:, phone_hmac:, at: Time.current)
      return 0 if phone_hmac.blank?

      for_account(account_id).active.where(phone_hmac: phone_hmac).update_all(withdrawn_at: at, updated_at: at)
    end
  end
end
