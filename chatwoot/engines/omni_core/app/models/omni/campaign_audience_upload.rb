# frozen_string_literal: true

module Omni
  class CampaignAudienceUpload < ApplicationRecord
    self.table_name = 'omni.campaign_audience_uploads'

    TTL = 24.hours

    belongs_to :account, class_name: '::Account'
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig'
    belongs_to :uploader, class_name: '::User', foreign_key: :uploaded_by, optional: true

    validates :file_name, presence: true, length: { maximum: 40 }
    validates :row_count, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :valid_count, numericality: { only_integer: true, greater_than_or_equal_to: 0 }
    validates :expires_at, presence: true
    validate :channel_belongs_to_account

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :expired, -> { where(expires_at: ..Time.current) }

    def rows
      return [] if encrypted_rows.blank?

      Omni::SecretBox.decrypt_json(encrypted_rows)
    end

    def rows=(value)
      self.encrypted_rows = value.nil? ? nil : Omni::SecretBox.encrypt_json(value)
    end

    def first_row_preview
      return nil if encrypted_first_row_preview.blank?

      Omni::SecretBox.decrypt_json(encrypted_first_row_preview)
    end

    def first_row_preview=(value)
      self.encrypted_first_row_preview = value.nil? ? nil : Omni::SecretBox.encrypt_json(value)
    end

    private

    def channel_belongs_to_account
      return if account_id.blank? || channel_config.nil?
      return if channel_config.account_id == account_id

      errors.add(:channel_config, 'must belong to the same account')
    end
  end
end
