# frozen_string_literal: true

module Omni
  module StoreEvents
    # Every limit of store messages, in one place. The owner decides the numbers.
    module Limits
      # Order messages need no consent, so they are capped per day (UTC). Cart reminders have the campaign caps.
      WORKSPACE_DAILY = 10_000
      PHONE_DAILY = 6
      # Without a date for its status, an order created longer ago than this is not written about.
      FRESH_ORDER = 14.days
      # A number gets at most this many campaigns of one rule in one window, so this many messages.
      CAMPAIGNS_PER_PHONE = 5
      # A stored event the workers never finished is given up after this long.
      GIVE_UP = 1.day
      MAX_FAILURES = 3
      MAX_TOTAL = 1_000_000_000
      NAME_LENGTH = 60
      ITEMS_LENGTH = 200

      # nil, or the reason. Takes one of today's places for the phone and for the workspace.
      def self.take(account_id, phone_hmac)
        return 'phone_daily_cap' unless count("#{account_id}:#{phone_hmac}", PHONE_DAILY)

        'daily_cap' unless count(account_id.to_s, WORKSPACE_DAILY)
      end

      def self.count(name, limit)
        key = "omni:store:cap:#{name}:#{Time.now.utc.to_date}"
        ::Redis::Alfred.with do |conn|
          used = conn.incr(key)
          conn.expire(key, 2.days.to_i) if used == 1
          used <= limit
        end
      end
      private_class_method :count
    end
  end
end
