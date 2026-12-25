# frozen_string_literal: true

module Omni
  # Trailing-edge coalesced monitor publisher + version-guarded Redis snapshot cache (🟠 1, 🟡 6, 🟡 11).
  # On notify: INCR version, DEL stale cache, acquire 1000ms debounce lock (NX PX 1000),
  # and schedule MonitorBroadcastJob after 0.3s ONLY if acquired. The job deletes the lock
  # first, computes from DB, and writes cache atomically only if version did not advance.
  class MonitorSnapshotPublisher
    CACHE_TTL_SEC = Integer(ENV.fetch('OMNI_MONITOR_CACHE_TTL_SEC', 30))
    DEBOUNCE_TTL_MS = 1000
    TRAIL_WAIT_SEC = 0.3

    class << self
      def notify!(account_id:, reason: 'updated', workgroup_ids: nil)
        return if account_id.blank?

        acct_id = account_id.to_i
        bump_version_and_invalidate!(acct_id)
        return unless acquire_debounce_lock?(acct_id)

        Omni::MonitorBroadcastJob.set(wait: TRAIL_WAIT_SEC.seconds)
                                 .perform_later(acct_id, reason.to_s, Array(workgroup_ids).map(&:to_i).uniq)
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorSnapshotPublisher] notify! failed for account #{account_id}: #{e.message}")
      end

      def release_debounce_lock!(account_id)
        return unless redis_available?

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

      def snapshot_key(account_id)
        "omni:monitor:snapshot:#{account_id.to_i}:all"
      end

      private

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

        result = ::Redis::Alfred.with { |conn| conn.set(debounce_key(account_id), '1', nx: true, px: DEBOUNCE_TTL_MS) }
        [true, 'OK'].include?(result)
      end

      def redis_available?
        defined?(::Redis::Alfred) && ::Redis::Alfred.respond_to?(:with)
      end
    end
  end
end
