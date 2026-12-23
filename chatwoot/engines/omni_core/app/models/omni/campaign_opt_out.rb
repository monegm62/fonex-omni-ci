# frozen_string_literal: true

module Omni
  class CampaignOptOut < ApplicationRecord
    self.table_name = 'omni.campaign_opt_outs'

    SOURCES = %w[keyword button meta_131050 api user_preferences manual].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :inbox, class_name: '::Inbox', optional: true

    validates :source, presence: true, inclusion: { in: SOURCES }
    validates :phone_hmac, uniqueness: { scope: :account_id }, allow_nil: true
    validates :bsuid_hmac, uniqueness: { scope: :account_id }, allow_nil: true
    validate :require_identity_hash
    validate :inbox_belongs_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    private

    def require_identity_hash
      return if phone_hmac.present? || bsuid_hmac.present?

      errors.add(:base, 'Either phone_hmac or bsuid_hmac is required')
    end

    def inbox_belongs_to_account
      return if account_id.blank? || inbox.nil?
      return if inbox.account_id == account_id

      errors.add(:inbox, 'must belong to the same account')
    end
  end
end
