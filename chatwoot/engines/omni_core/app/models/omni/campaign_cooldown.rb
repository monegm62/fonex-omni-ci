# frozen_string_literal: true

module Omni
  # Tracks per-person marketing cooldowns (24h after Meta 131049/131066) and
  # permanent suppression after recipient block (130403). Contains hashes only.
  class CampaignCooldown < ApplicationRecord
    self.table_name = 'omni.campaign_cooldowns'

    REASON_CODES = %w[131049 131066 130403].freeze
    DEFAULT_COOLDOWN = 24.hours
    # Sentinel for recipient block (130403): active until the customer sends a new inbound message.
    INDEFINITE_UNTIL = Time.utc(9999, 12, 31, 23, 59, 59).freeze

    belongs_to :account, class_name: '::Account'

    validates :reason_code, presence: true, inclusion: { in: REASON_CODES }
    validates :cooldown_until, presence: true
    validates :phone_hmac, uniqueness: { scope: :account_id }, allow_nil: true
    validates :bsuid_hmac, uniqueness: { scope: :account_id }, allow_nil: true
    validate :require_identity_hash

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, ->(at = Time.current) { where('cooldown_until > ?', at) }

    class << self
      def record!(account_id:, reason_code:, phone_hmac: nil, bsuid_hmac: nil, duration: DEFAULT_COOLDOWN, until_time: nil)
        return nil if phone_hmac.blank? && bsuid_hmac.blank?

        target_until = until_time || (Time.current + duration)
        row = existing_for(account_id, phone_hmac, bsuid_hmac)
        if row
          row.update!(reason_code: reason_code, cooldown_until: target_until) if target_until >= row.cooldown_until
          return row
        end

        create!(account_id: account_id, phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac,
                reason_code: reason_code, cooldown_until: target_until)
      rescue ActiveRecord::RecordNotUnique
        existing_for(account_id, phone_hmac, bsuid_hmac)
      end

      def record_block!(account_id:, phone_hmac: nil, bsuid_hmac: nil)
        record!(account_id: account_id, reason_code: '130403',
                phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac, until_time: INDEFINITE_UNTIL)
      end

      def clear_block!(account_id:, phone_hmac: nil, bsuid_hmac: nil)
        return 0 if phone_hmac.blank? && bsuid_hmac.blank?

        scope = for_account(account_id).where(reason_code: '130403')
        deleted = 0
        deleted += scope.where(phone_hmac: phone_hmac).delete_all if phone_hmac.present?
        deleted += scope.where(bsuid_hmac: bsuid_hmac).delete_all if bsuid_hmac.present?
        deleted
      end

      def active_phone_hmacs(account_id:, hmacs:, at: Time.current)
        return Set.new if hmacs.blank?

        for_account(account_id).active(at).where(phone_hmac: hmacs).pluck(:phone_hmac).to_set
      end

      def active_bsuid_hmacs(account_id:, hmacs:, at: Time.current)
        return Set.new if hmacs.blank?

        for_account(account_id).active(at).where(bsuid_hmac: hmacs).pluck(:bsuid_hmac).to_set
      end

      def blocked?(account_id:, phone_hmac: nil, bsuid_hmac: nil, at: Time.current, reason_code: nil)
        scope = for_account(account_id).active(at)
        scope = scope.where(reason_code: reason_code) if reason_code
        return true if phone_hmac.present? && scope.exists?(phone_hmac: phone_hmac)

        bsuid_hmac.present? && scope.exists?(bsuid_hmac: bsuid_hmac)
      end

      private

      def existing_for(account_id, phone_hmac, bsuid_hmac)
        scope = for_account(account_id)
        (scope.find_by(phone_hmac: phone_hmac) if phone_hmac.present?) ||
          (scope.find_by(bsuid_hmac: bsuid_hmac) if bsuid_hmac.present?)
      end
    end

    private

    def require_identity_hash
      return if phone_hmac.present? || bsuid_hmac.present?

      errors.add(:base, 'Either phone_hmac or bsuid_hmac is required')
    end
  end
end
