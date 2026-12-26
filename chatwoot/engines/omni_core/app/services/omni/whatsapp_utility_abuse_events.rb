# frozen_string_literal: true

module Omni
  # Mixed into WhatsappAccountRestrictionEvents: Meta found marketing sent as utility templates.
  # https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization
  module WhatsappUtilityAbuseEvents
    private

    # Meta sends the warning, the limit, the ban and the end of both as one event, ACCOUNT_RESTRICTION: only the
    # violation type tells them apart. All of them are about utility templates and leave marketing alone.
    def handle_utility_abuse(configs, value, type)
      return lift_utility(configs) if type.end_with?('_RECOVERY', '_UNBAN')
      return warn_of_utility_abuse(configs, value, type) if value['restriction_info'].blank?

      ends = restriction_end(value)
      return if ends&.past?

      configs.each { |cfg| Omni::CampaignSendGate.restrict!(cfg, 'utility_restricted', until_time: ends) }
      record_alert(configs, 'whatsapp.account_restricted', restriction: 'utility')
    end

    def lift_utility(configs)
      configs.each { |cfg| cfg.update!(utility_restricted_at: nil, utility_restricted_until: nil) }
      enqueue_template_sync(configs)
    end

    # Order messages go on: a store's campaign cannot be resumed by hand, and nothing is restricted yet.
    def warn_of_utility_abuse(configs, value, type)
      heard = { business_account_id: configs.first.inbox.channel.provider_config['business_account_id'],
                event_time: value['event_time'], violation_type: type }
      configs = configs.reject { |cfg| heard?(cfg.account_id, heard) }
      configs.each do |cfg|
        open_campaigns(cfg).where(template_category: 'UTILITY', origin: nil)
                           .find_each { |campaign| Omni::CampaignOutcomeService.pause_campaign!(campaign, 'policy_violation') }
      end
      record_alert(configs, 'whatsapp.policy_violation', **heard)
    end
  end
end
