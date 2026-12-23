# frozen_string_literal: true

module Omni
  # Counts recent MARKETING sends per recipient identity across all campaigns of
  # a workspace using batched indexed queries (no per-row queries).
  module CampaignFrequencyCap
    class << self
      def capped_phone_hmacs(account_id:, hmacs:, cap:, window_days:)
        return Set.new if hmacs.blank? || cap.nil? || cap <= 0

        since = window_days.days.ago
        counts = marketing_scope(account_id, since)
                 .where(phone_hmac: hmacs)
                 .group(:phone_hmac)
                 .count
        counts.select { |_hmac, count| count >= cap }.keys.to_set
      end

      def capped_bsuid_hmacs(account_id:, hmacs:, cap:, window_days:)
        return Set.new if hmacs.blank? || cap.nil? || cap <= 0

        since = window_days.days.ago
        counts = marketing_scope(account_id, since)
                 .where(bsuid_hmac: hmacs)
                 .group(:bsuid_hmac)
                 .count
        counts.select { |_hmac, count| count >= cap }.keys.to_set
      end

      IN_FLIGHT_TTL = 10.minutes

      # Takes one of the person's places for a send about to happen, so two campaigns cannot both take the
      # last one: sends on record plus sends in flight (Redis, added before it is counted).
      def reserve(account_id:, recipient_id:, cap:, window_days:, phone_hmac: nil, bsuid_hmac: nil)
        return true if cap.nil? || cap <= 0

        keys = in_flight_keys(account_id, phone_hmac, bsuid_hmac)
        in_flight = ::Redis::Alfred.with do |conn|
          keys.map do |key|
            conn.zadd(key, Time.current.to_f, recipient_id.to_s)
            conn.expire(key, IN_FLIGHT_TTL.to_i)
            conn.zcard(key)
          end
        end
        sent = count_sent(marketing_scope(account_id, window_days.days.ago), phone_hmac, bsuid_hmac)
        return true if in_flight.max.to_i + sent <= cap

        release(account_id: account_id, recipient_id: recipient_id, phone_hmac: phone_hmac, bsuid_hmac: bsuid_hmac)
        false
      end

      def release(account_id:, recipient_id:, phone_hmac: nil, bsuid_hmac: nil)
        ::Redis::Alfred.with do |conn|
          in_flight_keys(account_id, phone_hmac, bsuid_hmac).each { |key| conn.zrem(key, recipient_id.to_s) }
        end
      end

      private

      def in_flight_keys(account_id, phone_hmac, bsuid_hmac)
        [phone_hmac, bsuid_hmac].compact_blank.map { |identity| "omni:freq:#{account_id}:#{identity}" }
      end

      def count_sent(scope, phone_hmac, bsuid_hmac)
        matches = []
        matches << scope.where(phone_hmac: phone_hmac) if phone_hmac.present?
        matches << scope.where(bsuid_hmac: bsuid_hmac) if bsuid_hmac.present?
        matches.reduce(:or)&.count.to_i
      end

      def marketing_scope(account_id, since)
        Omni::CampaignRecipient
          .for_account(account_id)
          .joins(:campaign)
          .merge(Omni::Campaign.for_account(account_id).where(template_category: 'MARKETING'))
          .where(sent_at: since..)
          .where(status: %w[sent delivered read held unknown])
      end
    end
  end
end
