# frozen_string_literal: true

module Omni
  class CampaignRecipient < ApplicationRecord
    self.table_name = 'omni.campaign_recipients'

    STATUSES = %w[pending held sending sent delivered read failed unknown cancelled].freeze
    STATUS_RANK = { 'sent' => 1, 'delivered' => 2, 'read' => 3 }.freeze
    FAILED_OVERRIDABLE_STATUSES = %w[pending sending held sent unknown].freeze
    HELD_OVERRIDABLE_STATUSES = %w[pending sending held unknown].freeze

    belongs_to :campaign, class_name: 'Omni::Campaign'
    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation', optional: true

    validates :status, inclusion: { in: STATUSES }
    validates :attempts, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :phone_e164, uniqueness: { scope: :campaign_id }, allow_nil: true
    validates :bsuid_hmac, uniqueness: { scope: :campaign_id }, allow_nil: true
    validates :wamid, uniqueness: true, allow_nil: true
    validate :require_identity_hash
    validate :associations_belong_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    def variables
      return {} if encrypted_variables.blank?

      Omni::SecretBox.decrypt_json(encrypted_variables)
    end

    def variables=(value)
      self.encrypted_variables = value.nil? ? nil : Omni::SecretBox.encrypt_json(value)
    end

    private

    def require_identity_hash
      return if phone_hmac.present? || bsuid_hmac.present?

      errors.add(:base, 'Either phone_hmac or bsuid_hmac is required')
    end

    def associations_belong_to_account
      return if account_id.blank?

      errors.add(:campaign, 'must belong to the same account') if campaign && campaign.account_id != account_id
      errors.add(:conversation, 'must belong to the same account') if conversation && conversation.account_id != account_id
    end
  end
end
