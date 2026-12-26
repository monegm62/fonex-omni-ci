# frozen_string_literal: true

module Omni
  # Per-campaign Redis lock (60s TTL, renewed per claim batch) ensuring at most
  # one active dispatcher processes a campaign at a time.
  class CampaignDispatchLock
    LOCK_TTL = 60
    attr_reader :lock_key

    def initialize(campaign_id)
      @lock_key = "omni:campaign:#{campaign_id}:dispatch"
      @token = SecureRandom.hex(12)
    end

    def acquire
      ::Redis::Alfred.set(@lock_key, @token, nx: true, ex: LOCK_TTL) ? true : false
    end

    def renew!
      result = ::Redis::Alfred.with do |conn|
        conn.watch(@lock_key) do
          next conn.unwatch && nil unless conn.get(@lock_key) == @token

          conn.multi { |tx| tx.expire(@lock_key, LOCK_TTL) }
        end
      end
      result.present?
    end

    def release
      ::Redis::Alfred.delete_if_equals(@lock_key, @token)
    end

    def self.locked?(campaign_id)
      ::Redis::Alfred.exists?("omni:campaign:#{campaign_id}:dispatch")
    end
  end
end
