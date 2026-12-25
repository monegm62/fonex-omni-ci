# frozen_string_literal: true

module Omni
  module PublicApi
    # What was used of a limit in the current minute or day, counted in Redis so that every server process
    # sees the same number. An installation can change a number: OMNI_RATE_LIMIT_PUBLIC_API_<KIND>.
    class RateLimit
      LIMITS = {
        'key' => [120, 1.minute], 'address' => [300, 1.minute], 'failed' => [10, 1.minute],
        # For a whole company. While numbers are masked, an exact search still confirms a guess.
        'masked_search' => [10, 1.minute],
        # For a whole company: WhatsApp asks money for templates.
        'template_minute' => [60, 1.minute], 'template_day' => [1_000, 1.day]
      }.freeze

      attr_reader :limit

      def self.count(kind, who)
        new(kind, who)
      end

      def initialize(kind, who)
        default, window = LIMITS.fetch(kind)
        @limit = ENV.fetch("OMNI_RATE_LIMIT_PUBLIC_API_#{kind.upcase}", default).to_i
        number = Time.now.to_i / window.to_i
        @resets_at = (number + 1) * window.to_i
        @counter = "omni:public_api:#{kind}:#{who}:#{number}"
        @used = ::Redis::Alfred.with do |conn|
          conn.multi do |tx|
            tx.incr(@counter)
            tx.expire(@counter, window.to_i * 2)
          end
        end.first
      end

      def exceeded?
        @used > limit
      end

      # It was not used after all.
      def give_back!
        ::Redis::Alfred.with { |conn| conn.decr(@counter) }
      end

      def headers
        shown = { 'X-RateLimit-Limit' => limit, 'X-RateLimit-Remaining' => [limit - @used, 0].max, 'X-RateLimit-Reset' => @resets_at }
        shown['Retry-After'] = [@resets_at - Time.now.to_i, 1].max if exceeded?
        shown.transform_values(&:to_s)
      end
    end
  end
end
