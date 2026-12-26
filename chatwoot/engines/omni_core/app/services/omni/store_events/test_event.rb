# frozen_string_literal: true

module Omni
  module StoreEvents
    # "Send a test event": an entry in the list saying what the rule would do. It has no phone number.
    module TestEvent
      def self.call(connection, event_type)
        Omni::StoreEvent.create!(
          account_id: connection.account_id, store_connection: connection, event_type: event_type,
          dedupe_key: "test:#{SecureRandom.uuid}", order_number: 'TEST', occurred_at: Time.current,
          status: 'test', reason: verdict(connection.account_id, event_type)
        )
      end

      def self.verdict(account_id, event_type)
        return 'switched_off' unless Omni::StoreEvents.enabled?(account_id)

        rule = Omni::StoreEventRule.find_by(account_id: account_id, event_type: event_type)
        return 'rule_off' unless rule&.enabled
        return 'channel_unavailable' unless rule.channel_config&.enabled

        template = rule.template
        return 'template_not_approved' unless template

        blocked = Omni::CampaignSendGate.check(config: rule.channel_config, template_name: template['name'],
                                               language: template['language'], category: rule.category)
        blocked ? blocked.first : 'ready'
      end
    end
  end
end
