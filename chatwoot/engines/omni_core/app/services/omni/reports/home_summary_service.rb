# frozen_string_literal: true

module Omni
  module Reports
    class HomeSummaryService
      def initialize(scope:)
        @scope = scope
      end

      def call(now: Time.current)
        row = fetch_counts(now)
        {
          timezone: @scope.timezone,
          last_24h: build_bucket(row['last_24h'].to_i, row['prev_24h'].to_i),
          this_week: build_bucket(row['this_week'].to_i, row['prev_week'].to_i)
        }
      end

      private

      def fetch_counts(now)
        t_24h = now - 24.hours
        t_48h = now - 48.hours
        t_7d = now - 7.days
        t_14d = now - 14.days

        @scope.exec_query(
          <<~SQL,
            SELECT
              COUNT(*) FILTER (WHERE created_at >= ? AND created_at < ?) AS last_24h,
              COUNT(*) FILTER (WHERE created_at >= ? AND created_at < ?) AS prev_24h,
              COUNT(*) FILTER (WHERE created_at >= ? AND created_at < ?) AS this_week,
              COUNT(*) FILTER (WHERE created_at >= ? AND created_at < ?) AS prev_week
            FROM public.conversations
            WHERE account_id = ? AND created_at >= ? AND created_at < ?
          SQL
          [t_24h, now, t_48h, t_24h, t_7d, now, t_14d, t_7d, @scope.account.id, t_14d, now]
        ).first || {}
      end

      def build_bucket(current, previous)
        { count: current, prev_count: previous, delta_pct: compute_delta_pct(current, previous) }
      end

      def compute_delta_pct(current, previous)
        return current.positive? ? 100.0 : 0.0 if previous.zero?

        (((current - previous).to_f / previous) * 100.0).round(1)
      end
    end
  end
end
