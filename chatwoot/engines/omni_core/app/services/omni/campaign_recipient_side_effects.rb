# frozen_string_literal: true

module Omni
  # What one failed recipient means for that person: opt-out, cooldown or block suppression.
  module CampaignRecipientSideEffects
    private

    def apply_side_effect!(recipient, decision)
      case decision.side_effect
      when :opt_out
        record_opt_out!(recipient)
      when :cooldown_24h
        Omni::CampaignCooldown.record!(
          account_id: recipient.account_id, reason_code: decision.error_code,
          phone_hmac: recipient.phone_hmac, bsuid_hmac: recipient.bsuid_hmac
        )
      when :block_suppress
        Omni::CampaignCooldown.record_block!(
          account_id: recipient.account_id,
          phone_hmac: recipient.phone_hmac, bsuid_hmac: recipient.bsuid_hmac
        )
      end
    end

    def record_opt_out!(recipient)
      scope = Omni::CampaignOptOut.for_account(recipient.account_id)
      existing = (scope.find_by(phone_hmac: recipient.phone_hmac) if recipient.phone_hmac.present?) ||
                 (scope.find_by(bsuid_hmac: recipient.bsuid_hmac) if recipient.bsuid_hmac.present?)
      unless existing
        Omni::CampaignOptOut.create!(
          account_id: recipient.account_id, phone_hmac: recipient.phone_hmac,
          bsuid_hmac: recipient.bsuid_hmac, source: 'meta_131050', inbox_id: recipient.campaign&.inbox_id
        )
      end
      Omni::MarketingConsent.withdraw_for_phone!(account_id: recipient.account_id, phone_hmac: recipient.phone_hmac)
    rescue ActiveRecord::RecordNotUnique
      nil
    end
  end
end
