# frozen_string_literal: true

module Omni
  module StoreEvents
    # Meta wants permission before any message, order updates too. The admin says once where customers give it.
    module ConsentStatement
      MAX_LENGTH = 500

      def self.current(account_id) = Omni::WorkspaceSetting.find_by(account_id: account_id)&.store_consent_statement.presence

      # A rule that already sends goes on: only turning one on asks.
      def self.needed?(rule)
        !rule.marketing? && rule.enabled && rule.will_save_change_to_enabled? && current(rule.account_id).nil?
      end

      # false when there is nothing to keep.
      def self.record!(account, user, text, request)
        text = text.to_s.squish.truncate(MAX_LENGTH)
        return false if text.blank?

        Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id)
                              .update!(store_consent_statement: text, store_consent_at: Time.current, store_consent_by: user.id)
        Omni::AuditLog.record!(
          action: 'store_events.consent_stated', actor_user_id: user.id, account_id: account.id,
          target_type: 'Account', target_id: account.id, metadata: { statement: text }, request: request
        )
        true
      end
    end
  end
end
