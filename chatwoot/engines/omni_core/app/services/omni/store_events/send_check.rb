# frozen_string_literal: true

module Omni
  module StoreEvents
    # Asked again right before a store message leaves: what was right when it was queued may not be now.
    module SendCheck
      # nil: send. Else why not.
      def self.reason(event)
        return 'removed' unless event
        return 'store_off' unless event.store_connection.enabled
        return 'switched_off' unless Omni::StoreEvents.enabled?(event.account_id)

        rule = Omni::StoreEventRule.find_by(account_id: event.account_id, event_type: event.event_type)
        return 'rule_off' unless rule&.enabled
        return 'too_old' if event.occurred_at < rule.max_age_minutes.minutes.ago

        'ordered' if event.event_type == Omni::StoreEventRule::CART_EVENT && Omni::StoreEvents::CartStop.ordered_since?(event)
      end
    end
  end
end
