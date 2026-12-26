# frozen_string_literal: true

module Omni
  # Mixed into WhatsappAccountEventHandler: account_update events (bans, restrictions, reinstatement).
  module WhatsappAccountRestrictionEvents
    include Omni::WhatsappUtilityAbuseEvents

    private

    def handle_account_update(configs, value)
      event = value['event'].to_s.upcase
      ban_state = value.dig('ban_info', 'waba_ban_state').to_s.upcase
      record_waba_audit(configs, 'whatsapp.account_update',
                        { event: event, ban_state: ban_state.presence, violation_type: value.dig('violation_info', 'violation_type') })
      return enqueue_template_sync(configs) if event == Omni::WhatsappAccountEventHandler::TERMS_EVENT

      abuse = value.dig('violation_info', 'violation_type').to_s.upcase
      return handle_utility_abuse(configs, value, abuse) if abuse.start_with?('UTILITY_TEMPLATE_ABUSE')
      return apply_account_update(configs, value, ban_state) unless %w[ACCOUNT_VIOLATION VIOLATION].include?(event)

      handle_violation(configs, value, ban_state)
    end

    # A warning restricts nothing, but nothing more goes out until an admin has read it.
    def handle_violation(configs, value, ban_state)
      heard = { business_account_id: configs.first.inbox.channel.provider_config['business_account_id'],
                event_time: value['event_time'], violation_type: value.dig('violation_info', 'violation_type') }
      configs = configs.reject { |cfg| heard?(cfg.account_id, heard) }
      return if configs.empty?

      apply_account_update(configs, value, ban_state)
      pause_campaigns!(configs, reason: 'policy_violation')
      # Recorded last: a retry after a failed pause must not be taken for a redelivery.
      record_alert(configs, 'whatsapp.policy_violation', **heard)
    end

    # Meta redelivers; the same event must not pause again what an admin has resumed.
    def heard?(account_id, heard)
      return false if heard[:event_time].blank?

      Omni::AuditLog.where(account_id: account_id, action: 'whatsapp.policy_violation')
                    .exists?(['metadata @> ?::jsonb', heard.compact.to_json])
    end

    def handle_account_review(configs, value)
      decision = value['decision'].to_s.upcase
      record_waba_audit(configs, 'whatsapp.account_review', { decision: decision.presence })
      return pause_for_review(configs) if %w[PENDING DEFERRED].include?(decision)
      return unless decision == 'REJECTED'

      restrict_accounts(configs, 'warning', nil)
      record_alert(configs, 'whatsapp.account_restricted', restriction: 'account')
    end

    # Meta will not send for an account under review; nothing is restricted, and a new account has nothing to pause.
    def pause_for_review(configs)
      paused = pause_campaigns!(configs, reason: 'account_review')
      record_alert(paused, 'whatsapp.account_in_review')
    end

    def apply_account_update(configs, value, ban_state)
      # DISABLED_UPDATE also announces that the account is back.
      return reinstate(configs) if ban_state == 'REINSTATE'

      value = without_unrelated_restrictions(value)
      return unless value

      ends = restriction_end(value)
      # Already over: recorded above, blocks nothing. A ban says more than its date, so it stays, undated.
      return if ends&.past? && !Omni::WhatsappAccountEventHandler::BAN_STATES.include?(ban_state)

      apply_restriction(configs, value, ban_state, (ends if ends&.future?))
    end

    # One alert for the workspace, however many of its numbers share the business account.
    def record_alert(configs, action, **metadata)
      configs.uniq(&:account_id).each do |cfg|
        Omni::AuditLog.record!(
          action: action, account_id: cfg.account_id, target_type: 'Omni::ChannelConfig', target_id: cfg.id,
          metadata: { channel: cfg.inbox.name }.merge(metadata).compact
        )
      end
    end

    # Calls and adding numbers do not stop templates. nil: the event restricts nothing else.
    def without_unrelated_restrictions(value)
      listed = Array(value['restriction_info'])
      kept = listed.reject { |info| info.is_a?(Hash) && info['restriction_type'].to_s.match?(/ADD_PHONE_NUMBER|CALLING/) }
      return value if kept.size == listed.size || value['ban_info']

      value.merge('restriction_info' => kept) if kept.any?
    end

    def apply_restriction(configs, value, ban_state, ends)
      event = value['event'].to_s.upcase
      if Omni::WhatsappAccountEventHandler::RESTRICTION_EVENTS.include?(event) || value['restriction_info'].present? ||
         Omni::WhatsappAccountEventHandler::BAN_STATES.include?(ban_state)
        restrict_accounts(configs, ban_state == 'DISABLE' ? 'disconnected' : 'warning', ends)
        record_alert(configs, 'whatsapp.account_restricted', restriction: 'account')
      elsif event == 'UTILITY_RESTRICTION' || value.dig('violation_info', 'violation_type').to_s.upcase.include?('UTILITY')
        configs.each { |cfg| Omni::CampaignSendGate.restrict!(cfg, 'utility_restricted', until_time: ends) }
        record_alert(configs, 'whatsapp.account_restricted', restriction: 'utility')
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
