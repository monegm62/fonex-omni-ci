# frozen_string_literal: true

module Omni
  # Records real measured sweeper execution intervals (min/avg/max gap in seconds) in Redis
  # so the Realtime Monitor reports observed cadence rather than configured cron intervals (🟡 9).
  class SweeperTelemetry
    KEY_PREFIX = 'omni:monitor:sweeper:'
    MAX_SAMPLES = 20
    TTL_SECONDS = 86_400

    class << self
      def record_run!(job_name:, started_at:, duration_ms:, affected_count: 0)
        return unless redis_available?

        key = "#{KEY_PREFIX}#{job_name}"
        prev = read_record(key)
        gaps = Array(prev['gaps_sec']).map(&:to_f)
        if prev['last_run_at'].present?
          gap = (started_at - Time.zone.parse(prev['last_run_at'])).round(3)
          gaps << gap if gap >= 0
          gaps = gaps.last(MAX_SAMPLES)
        end

        payload = build_payload(started_at: started_at, duration_ms: duration_ms,
                                affected_count: affected_count, gaps: gaps)
        ::Redis::Alfred.setex(key, payload.to_json, TTL_SECONDS)
        payload
      rescue StandardError => e
        Rails.logger.warn("[Omni::SweeperTelemetry] Failed recording #{job_name}: #{e.message}")
        nil
      end

      def snapshot
        disconnect = read_public_stats('disconnect_sweep')
        handover = read_public_stats('handover_sweep')
        {
          sweeper_queue: Omni::CronSchedule::SWEEPER_QUEUE,
          cron_poll_interval_sec: Omni::CronSchedule.poll_interval_sec,
          disconnect_sweep: disconnect,
          handover_sweep: handover,
          sweepers: { disconnect_sweep: disconnect, handover_sweep: handover }
        }
      end

      def reset!(job_name)
        return unless redis_available?

        ::Redis::Alfred.delete("#{KEY_PREFIX}#{job_name}")
      rescue StandardError
        nil
      end

      private

      def build_payload(started_at:, duration_ms:, affected_count:, gaps:)
        {
          'last_run_at' => started_at.iso8601(3),
          'duration_ms' => duration_ms.to_f.round(2),
          'affected_count' => affected_count.to_i,
          'sample_count' => gaps.size,
          'min_gap_sec' => gaps.min&.round(3),
          'avg_gap_sec' => gaps.any? ? (gaps.sum / gaps.size).round(3) : nil,
          'max_gap_sec' => gaps.max&.round(3),
          'gaps_sec' => gaps
        }
      end

      def read_public_stats(job_name)
        rec = read_record("#{KEY_PREFIX}#{job_name}")
        {
          last_run_at: rec['last_run_at'],
          duration_ms: rec['duration_ms'],
          affected_count: rec['affected_count'].to_i,
          sample_count: rec['sample_count'].to_i,
          min_gap_sec: rec['min_gap_sec'],
          avg_gap_sec: rec['avg_gap_sec'],
          max_gap_sec: rec['max_gap_sec']
        }
      end

      def read_record(key)
        return {} unless redis_available?

        raw = ::Redis::Alfred.get(key)
        raw.present? ? JSON.parse(raw) : {}
      rescue StandardError
        {}
      end

      def redis_available?
        defined?(::Redis::Alfred) && ::Redis::Alfred.respond_to?(:with)
      end
    end
  end
end
