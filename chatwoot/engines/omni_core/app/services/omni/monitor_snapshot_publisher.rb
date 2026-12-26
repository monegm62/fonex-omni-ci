# frozen_string_literal: true

module Omni
  # Trailing-edge coalesced monitor publisher + version-guarded Redis snapshot cache (🟠 1, 🟡 6, 🟡 11).
  # On notify: INCR version and DEL stale cache, always. A MonitorBroadcastJob only while a monitor page is
  # open somewhere, and at most one every EVERY seconds: a page that opens reads the numbers itself.
  # The job deletes the lock first, computes from DB, and writes cache atomically only if version did not advance.
  class MonitorSnapshotPublisher
    CACHE_TTL_SEC = Integer(ENV.fetch('OMNI_MONITOR_CACHE_TTL_SEC', 30))
    TRAIL_WAIT_SEC = 0.3
    EVERY = 5.seconds
    # Longer than EVERY, for a job that is lost or late.
    LOCK_TTL = 15.seconds
    # A page says it is open when it subscribes and at each check (MonitorChannel, every 60 seconds).
    WATCH_TTL = 150.seconds

    class << self
      def notify!(account_id:, reason: 'updated', workgroup_ids: nil)
        return if account_id.blank?

        acct_id = account_id.to_i
        bump_version_and_invalidate!(acct_id)
        schedule!(acct_id, reason, workgroup_ids) if watched?(acct_id)
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorSnapshotPublisher] notify! failed for account #{account_id}: #{e.message}")
      end

      # opened: a page that has just come gets a picture now, for what changed since it read the numbers.
      def watched!(account_id, opened: false)
        ::Redis::Alfred.set(watch_key(account_id), 1, ex: WATCH_TTL)
        schedule!(account_id.to_i, 'opened') if opened
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorSnapshotPublisher] watched! failed for account #{account_id}: #{e.message}")
      end

      def watched?(account_id) = ::Redis::Alfred.exists?(watch_key(account_id))

      # Called by the job as it starts.
      def release_debounce_lock!(account_id)
        return unless redis_available?

        ::Redis::Alfred.set(ran_key(account_id), 1, ex: EVERY)
        ::Redis::Alfred.delete(debounce_key(account_id))
      rescue StandardError
        nil
      end

      def current_version(account_id)
        return '0' unless redis_available?

        (::Redis::Alfred.get(version_key(account_id)) || '0').to_s
      rescue StandardError
        '0'
      end

      def read_cached_snapshot(account_id)
        return nil unless redis_available?

        raw = ::Redis::Alfred.get(snapshot_key(account_id))
        raw.present? ? JSON.parse(raw, symbolize_names: true) : nil
      rescue StandardError
        nil
      end

      # Atomic WATCH/MULTI version-checked cache write (🟡 6) compatible with Redis::Namespace & MockRedis.
      def write_snapshot_if_current!(account_id:, expected_version:, snapshot:)
        return false unless redis_available?

        ver_key = version_key(account_id)
        snap_key = snapshot_key(account_id)
        ::Redis::Alfred.with { |conn| cas_write_snapshot(conn, ver_key, snap_key, expected_version.to_s, snapshot.to_json) }
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorSnapshotPublisher] cache write failed: #{e.message}")
        false
      end

      def version_key(account_id)
        "omni:monitor:ver:#{account_id.to_i}"
      end

      def debounce_key(account_id)
        "omni:monitor:debounce:#{account_id.to_i}"
      end

      def ran_key(account_id) = "omni:monitor:ran:#{account_id.to_i}"
      def watch_key(account_id) = "omni:monitor:watch:#{account_id.to_i}"

      def snapshot_key(account_id)
        "omni:monitor:snapshot:#{account_id.to_i}:all"
      end

      private

      def schedule!(account_id, reason, workgroup_ids = nil)
        return unless acquire_debounce_lock?(account_id)

        rest = ::Redis::Alfred.with { |conn| conn.pttl(ran_key(account_id)) } / 1000.0
        Omni::MonitorBroadcastJob.set(wait: [rest, TRAIL_WAIT_SEC].max.seconds)
                                 .perform_later(account_id, reason.to_s, Array(workgroup_ids).map(&:to_i).uniq)
      end

      def cas_write_snapshot(conn, ver_key, snap_key, expected_ver, payload_json)
        written = false
        conn.watch(ver_key) do
          if (conn.get(ver_key) || '0').to_s == expected_ver
            written = conn.multi { |tx| tx.setex(snap_key, CACHE_TTL_SEC, payload_json) }.present?
          else
            conn.unwatch
          end
        end
        written
      end

      def bump_version_and_invalidate!(account_id)
        return unless redis_available?

        ::Redis::Alfred.with do |conn|
          conn.incr(version_key(account_id))
          conn.del(snapshot_key(account_id))
        end
      end

      def acquire_debounce_lock?(account_id)
        return true unless redis_available?

        result = ::Redis::Alfred.with { |conn| conn.set(debounce_key(account_id), '1', nx: true, ex: LOCK_TTL.to_i) }
        [true, 'OK'].include?(result)
      end

      def redis_available?
        defined?(::Redis::Alfred) && ::Redis::Alfred.respond_to?(:with)
      end
    end
  end
end
