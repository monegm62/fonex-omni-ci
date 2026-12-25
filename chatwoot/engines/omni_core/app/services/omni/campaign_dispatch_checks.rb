# frozen_string_literal: true

module Omni
  # Mixed into CampaignDispatcher: whether this person may get this message now.
  module CampaignDispatchChecks
    private

    # A store message is asked about again, and dropped with the reason on its event.
    def drop_store_message?(recipient)
      return false unless @campaign.origin == 'store_event'

      event = Omni::StoreEvent.includes(:store_connection).find_by(recipient_id: recipient.id)
      reason = Omni::StoreEvents::SendCheck.reason(event)
      return false unless reason

      settle!(recipient, status: 'cancelled')
      event&.skip!(reason)
      true
    end

    # Blocked in the product (not by the customer): nothing goes to them.
    def contact_blocked?(recipient)
      recipient.phone_e164.present? &&
        ::Contact.where(account_id: @campaign.account_id, phone_number: recipient.phone_e164, blocked: true).exists?
    end

    # A store's order update is a service message: a marketing opt-out does not stop it, a block still does.
    def service_message? = @campaign.origin == 'store_event' && @campaign.template_category == 'UTILITY'

    def opted_out?(recipient)
      return false if service_message?

      target = recipient.phone_e164.presence || recipient.bsuid_hmac
      return Omni::CampaignOptOut.for_account(@campaign.account_id).exists?(bsuid_hmac: recipient.bsuid_hmac) if recipient.phone_e164.blank?

      Omni::MarketingOptOutGuard.opted_out?(account_id: @campaign.account_id, recipient: target)
    end

    def in_cooldown?(recipient)
      Omni::CampaignCooldown.blocked?(
        account_id: @campaign.account_id, phone_hmac: recipient.phone_hmac, bsuid_hmac: recipient.bsuid_hmac,
        reason_code: ('130403' if service_message?)
      )
    end
  end
end
