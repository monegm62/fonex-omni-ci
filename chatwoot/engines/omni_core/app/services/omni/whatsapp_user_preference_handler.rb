# frozen_string_literal: true

module Omni
  # Applies Meta user_preferences webhook entries for marketing messages.
  # A stop always creates/keeps an opt-out and withdraws active consent.
  # A resume removes only opt-outs originally recorded from user_preferences, and only older ones:
  # webhooks can arrive late and out of order, so the event's own time decides.
  module WhatsappUserPreferenceHandler
    class << self
      def handle!(configs:, value:)
        account_ids = configs.map(&:account_id).uniq
        Array(value['user_preferences']).each do |entry|
          next unless entry.is_a?(Hash) && marketing_category?(entry['category'])

          process_entry(account_ids, entry)
        end
      end

      private

      def marketing_category?(category)
        cat = category.to_s.strip.downcase
        cat.empty? || cat == 'marketing_messages'
      end

      def process_entry(account_ids, entry)
        phone_hmac = Omni::PhoneHmac.for_phone(entry['wa_id'])
        bsuid_hmac = Omni::PhoneHmac.for_bsuid(entry['user_id'])
        return if phone_hmac.nil? && bsuid_hmac.nil?

        action = entry['value'].to_s.strip.downcase
        return unless %w[stop resume].include?(action)

        at = event_time(entry['timestamp'])
        account_ids.each do |account_id|
          if action == 'stop'
            record_stop!(account_id, phone_hmac, bsuid_hmac, at)
          else
            remove_preference_stop!(account_id, phone_hmac, bsuid_hmac, at)
          end
          Omni::AuditLog.record!(
            action: 'campaign.user_preference_updated', account_id: account_id,
            target_type: 'Omni::CampaignOptOut', metadata: { action: action }
          )
        end
      end

      def event_time(raw)
        epoch = Integer(raw.to_s, exception: false)
        epoch&.positive? ? Time.zone.at(epoch) : Time.current
      end

      def record_stop!(account_id, phone_hmac, bsuid_hmac, at)
        existing = find_existing(account_id, phone_hmac, bsuid_hmac)
        if existing
          link_missing_identifiers!(account_id, existing, phone_hmac, bsuid_hmac)
          preference_stops(account_id, phone_hmac, bsuid_hmac)
            .where('COALESCE(preference_at, created_at) < ?', at).find_each { |row| row.update!(preference_at: at) }
        else
          Omni::CampaignOptOut.create!(
            account_id: account_id, phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac, source: 'user_preferences', preference_at: at
          )
        end
        Omni::MarketingConsent.withdraw_for_phone!(account_id: account_id, phone_hmac: phone_hmac, at: at)
      end

      def link_missing_identifiers!(account_id, existing, phone_hmac, bsuid_hmac)
        scope = Omni::CampaignOptOut.for_account(account_id)
        if existing.bsuid_hmac.blank? && bsuid_hmac.present? && !scope.exists?(bsuid_hmac: bsuid_hmac)
          existing.update!(bsuid_hmac: bsuid_hmac)
        end
        return unless existing.phone_hmac.blank? && phone_hmac.present? && !scope.exists?(phone_hmac: phone_hmac)

        existing.update!(phone_hmac: phone_hmac)
      end

      def remove_preference_stop!(account_id, phone_hmac, bsuid_hmac, at)
        preference_stops(account_id, phone_hmac, bsuid_hmac).where('COALESCE(preference_at, created_at) <= ?', at).destroy_all
      end

      def preference_stops(account_id, phone_hmac, bsuid_hmac)
        scope = Omni::CampaignOptOut.for_account(account_id)
        scope.where(phone_hmac: [phone_hmac].compact).or(scope.where(bsuid_hmac: [bsuid_hmac].compact))
             .where(source: 'user_preferences')
      end

      def find_existing(account_id, phone_hmac, bsuid_hmac)
        scope = Omni::CampaignOptOut.for_account(account_id)
        found = scope.find_by(phone_hmac: phone_hmac) if phone_hmac.present?
        found || (bsuid_hmac.present? ? scope.find_by(bsuid_hmac: bsuid_hmac) : nil)
      end
    end
  end
end
