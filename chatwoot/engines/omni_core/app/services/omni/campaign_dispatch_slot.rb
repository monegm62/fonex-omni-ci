# frozen_string_literal: true

module Omni
  # One of the few campaign batches sent at once, at most one per workspace. Who waits is kept in Redis in
  # order of first asking, so a chain that has just sent cannot take a slot ahead of one already waiting.
  class CampaignDispatchSlot
    SLOTS = 3
    WAITING = 'omni:campaign:waiting'
    # A waiter that has not asked again for this long has stopped (paused, cancelled, lost).
    WAITER_TTL = 60

    # What store messages hold instead: they never wait in this line.
    module Unshared
      def self.renew! = true
      def self.release = nil
    end

    # nil: not this campaign's turn; it keeps its place in the line.
    def self.take(account_id, campaign_id)
      member = "#{account_id}:#{campaign_id}"
      return unless turn?(account_id, member)

      workspace = Omni::CampaignDispatchLock.new("ws:#{account_id}")
      return unless workspace.acquire

      shared = Array.new(SLOTS) { |index| Omni::CampaignDispatchLock.new("slot:#{index}") }.find(&:acquire)
      return workspace.release && nil unless shared

      ::Redis::Alfred.with { |conn| conn.zrem(WAITING, member) }
      new(workspace, shared)
    end

    def self.turn?(account_id, member)
      accounts = waiting_ahead_of(member).map(&:to_i).uniq
      return false if accounts.include?(account_id) # an older campaign of the same workspace goes first

      free = Array.new(SLOTS) { |index| index }.count { |index| !Omni::CampaignDispatchLock.locked?("slot:#{index}") }
      accounts.count { |id| !Omni::CampaignDispatchLock.locked?("ws:#{id}") } < free
    end

    def self.waiting_ahead_of(member)
      ::Redis::Alfred.set("#{WAITING}:#{member}", 1, ex: WAITER_TTL)
      line = ::Redis::Alfred.with do |conn|
        conn.zadd(WAITING, Time.current.to_f, member, nx: true)
        conn.zrange(WAITING, 0, -1)
      end
      ahead, gone = line.take_while { |other| other != member }.partition { |other| ::Redis::Alfred.exists?("#{WAITING}:#{other}") }
      gone.each { |other| ::Redis::Alfred.with { |conn| conn.zrem(WAITING, other) } }
      ahead
    end
    private_class_method :turn?, :waiting_ahead_of

    def initialize(*locks)
      @locks = locks
    end

    def renew!
      @locks.each(&:renew!)
    end

    def release
      @locks.each(&:release)
    end
  end
end
