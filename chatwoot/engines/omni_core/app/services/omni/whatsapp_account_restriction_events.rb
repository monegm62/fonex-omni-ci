# frozen_string_literal: true

module Omni
  # Mixed into WhatsappAccountEventHandler: account_update events (bans, restrictions, reinstatement).
  module WhatsappAccountRestrictionEvents
    private

    def handle_account_update(configs, value)
      event = value['event'].to_s.upcase
      ban_state = value.dig('ban_info', 'waba_ban_state').to_s.upcase
      record_waba_audit(configs, 'whatsapp.account_update',
                        { event: event, ban_state: ban_state.presence, violation_type: value.dig('violation_info', 'violation_type') })
      # DISABLED_UPDATE also announces that the account is back.
      return reinstate(configs) if ban_state == 'REINSTATE'

      ends = restriction_end(value)
      # Already over: recorded above, blocks nothing. A ban says more than its date, so it stays, undated.
      return if ends&.past? && !Omni::WhatsappAccountEventHandler::BAN_STATES.include?(ban_state)

      apply_restriction(configs, value, ban_state, (ends if ends&.future?))
    end

    def apply_restriction(configs, value, ban_state, ends)
      event = value['event'].to_s.upcase
      if Omni::WhatsappAccountEventHandler::RESTRICTION_EVENTS.include?(event) || value['restriction_info'].present? ||
         Omni::WhatsappAccountEventHandler::BAN_STATES.include?(ban_state)
        restrict_accounts(configs, ban_state == 'DISABLE' ? 'disconnected' : 'warning', ends)
      elsif event == 'UTILITY_RESTRICTION' || value.dig('violation_info', 'violation_type').to_s.upcase.include?('UTILITY')
        configs.each { |cfg| Omni::CampaignSendGate.restrict!(cfg, 'utility_restricted', until_time: ends) }
      end
    end

    def restrict_accounts(configs, connection_status, until_time)
      configs.each do |cfg|
        Omni::CampaignSendGate.restrict!(cfg, 'account_restricted', until_time: until_time)
        # A dated warning never reopens a disabled account: only REINSTATE does.
        cfg.update!(connection_status: connection_status) unless cfg.connection_status == 'disconnected' && connection_status == 'warning'
      end
    end

    def reinstate(configs)
      configs.each do |cfg|
        Omni::CampaignSendGate.lift!(cfg)
        cfg.update!(connection_status: 'connected')
      end
      enqueue_template_sync(configs)
    end

    # The latest expiry in restriction_info; nil when any restriction there has none.
    def restriction_end(value)
      ends = Array(value['restriction_info']).map { |info| Integer((info['expiration'] if info.is_a?(Hash)).to_s, exception: false) }
      return if ends.empty? || ends.include?(nil)

      Time.zone.at(ends.max)
    end
  end
end
