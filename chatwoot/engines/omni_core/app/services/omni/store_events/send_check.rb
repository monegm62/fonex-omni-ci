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

        event.release_hold!
        return 'too_old' if too_old?(event, rule)

        'ordered' if event.event_type == Omni::StoreEventRule::CART_EVENT && Omni::StoreEvents::CartStop.ordered_since?(event)
      end

      # Time in quiet hours does not count, or a message held by them would be dropped when they end: neither the
      # hours as they are now, nor the time it was really held before somebody changed them.
      def self.too_old?(event, rule)
        now = Time.current
        quiet = Omni::QuietHours.for(event.account_id, event_type: event.event_type)
        awake = quiet ? quiet.awake_seconds(event.occurred_at, now) : now - event.occurred_at
        [awake, now - event.occurred_at - event.held_for].min > rule.max_age_minutes.minutes
      end
    end
  end
end
