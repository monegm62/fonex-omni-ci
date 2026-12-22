# frozen_string_literal: true

module Omni
  module Reports
    # The Historical aggregates pass (work order R7 B5): one grouping-sets
    # query over the ConversationMetrics base producing every chart
    # series of the dashboard. Split from HistoricalPerformanceService
    # for class length; the service owns params and KPIs.
    class HistoricalAggregates
      include GroupingSets
      include OperationalWindow
      include BreakdownRows

      # Dimensions of the single aggregates pass, in GROUPING() order.
      # Each grouping set below is one reference card series (work order
      # R7 B5): daily/weekly/monthly conversation lines, abandoned by
      # channel/day/week/month, and Metrics Performance by queue /
      # channel / platform / day hour / resolved month.
      DIMENSIONS = %i[inbox workgroup agent platform day week month hour abandoned_day
                      abandoned_week abandoned_month resolved_month].freeze
      GROUPING_SETS = {
        kpi: [], daily: %i[day], weekly: %i[week], monthly: %i[month],
        by_channel: %i[inbox], by_workgroup: %i[workgroup], by_agent: %i[agent],
        by_platform: %i[platform], by_day_hour: %i[hour],
        abandoned_daily: %i[abandoned_day], abandoned_weekly: %i[abandoned_week],
        abandoned_monthly: %i[abandoned_month], metrics_monthly: %i[resolved_month]
      }.freeze

      def initialize(scope:)
        @scope = scope
      end

      # sets: the GROUPING_SETS keys to compute (review of phases 4-6 H1:
      # a tab computes only what it shows); the KPI row is always computed.
      # Series not computed come back empty.
      def call(start_utc, end_utc, conv_filters:, workgroup_filter:, sets: GROUPING_SETS.keys)
        @active_sets = GROUPING_SETS.slice(:kpi, *sets)
        cte_sql, binds = ConversationMetrics.base_cte(
          account_id: @scope.account.id, start_utc: start_utc, end_utc: end_utc,
          conv_clauses: conv_filters.first, conv_binds: conv_filters.last
        )
        wg_clauses, wg_binds = workgroup_filter
        dims = dimension_sql
        rows = @scope.exec_query(aggregates_sql(cte_sql, dims, wg_clauses),
                                 aggregates_binds(binds, dims, wg_binds))
        serialize_aggregates(partition_rows(rows))
      end

      private

      def active_grouping_sets
        @active_sets
      end

      def aggregates_sql(cte_sql, dims, wg_clauses)
        <<~SQL
          #{cte_sql}
          SELECT
            #{grouping_mask_sql(dims)} AS grouping_mask,
            #{dimension_select_sql(dims)}
            #{aggregate_columns_sql}
          FROM base b
          #{inboxes_join_sql}
          #{wg_clauses.empty? ? '' : "WHERE #{wg_clauses.join(' AND ')}"}
          GROUP BY GROUPING SETS (#{grouping_sets_sql(dims)})
        SQL
      end

      # Binds in textual order: the CTE, the dimension expressions in the
      # SELECT list (GROUPING arguments, then the same expressions aliased),
      # the workgroup filter, then the dimension expressions again in
      # GROUP BY. Every bucket/hour dimension binds the workspace timezone.
      def aggregates_binds(cte_binds, dims, wg_binds)
        [*cte_binds, *timezone_binds(dims, 2), *wg_binds, *timezone_binds(dims, 1)]
      end

      def dimension_sql
        local = ->(col) { "((#{col} AT TIME ZONE 'UTC') AT TIME ZONE ?)" }
        bucket = ->(unit, col) { "date_trunc('#{unit}', #{local.call(col)})::date" }
        # Abandon time exists only for abandoned conversations; a
        # completed-unassigned entry counts as abandoned at completion.
        abandoned_at = '(CASE WHEN b.is_abandoned ' \
                       'THEN COALESCE(b.latest_abandoned_at, b.latest_completed_at) END)'
        {
          inbox: 'b.inbox_id', workgroup: 'b.workgroup_id', agent: 'b.assignee_id', platform: 'i.channel_type',
          day: bucket.call('day', 'b.created_at'), week: bucket.call('week', 'b.created_at'),
          month: bucket.call('month', 'b.created_at'),
          hour: "EXTRACT(HOUR FROM #{local.call('b.created_at')})::integer",
          abandoned_day: bucket.call('day', abandoned_at), abandoned_week: bucket.call('week', abandoned_at),
          abandoned_month: bucket.call('month', abandoned_at), resolved_month: bucket.call('month', 'b.resolved_at')
        }
      end

      def serialize_aggregates(grouped)
        grouped = Hash.new { |_h, _key| [] }.merge(grouped)
        {
          kpi_row: grouped[:kpi].first || {},
          trends: { daily: serialize_trend(grouped[:daily], 'day'),
                    weekly: serialize_trend(grouped[:weekly], 'week'),
                    monthly: serialize_trend(grouped[:monthly], 'month') },
          abandoned_trends: { daily: serialize_abandoned_trend(grouped[:abandoned_daily], 'abandoned_day'),
                              weekly: serialize_abandoned_trend(grouped[:abandoned_weekly], 'abandoned_week'),
                              monthly: serialize_abandoned_trend(grouped[:abandoned_monthly], 'abandoned_month') },
          by_channel: serialize_breakdown(grouped[:by_channel], 'inbox', inbox_names),
          by_workgroup: serialize_breakdown(grouped[:by_workgroup], 'workgroup', workgroup_names),
          by_agent: serialize_breakdown(grouped[:by_agent], 'agent', agent_names(grouped[:by_agent])),
          by_platform: serialize_platforms(grouped[:by_platform]),
          by_day_hour: @active_sets.key?(:by_day_hour) ? serialize_day_hours(grouped[:by_day_hour]) : [],
          metrics_monthly: serialize_metrics_monthly(grouped[:metrics_monthly])
        }
      end

      def serialize_trend(rows, bucket_key)
        rows.sort_by { |row| row[bucket_key].to_s }.map do |row|
          { bucket: row[bucket_key].to_s, total: row['total'].to_i, routed: row['routed'].to_i,
            resolved: row['resolved'].to_i, abandoned: row['abandoned'].to_i }
        end
      end

      # Rows whose abandon time is NULL (never abandoned) bucket together;
      # they are not part of the abandoned series.
      def serialize_abandoned_trend(rows, bucket_key)
        rows.reject { |row| row[bucket_key].nil? }.sort_by { |row| row[bucket_key].to_s }
            .map { |row| { bucket: row[bucket_key].to_s, abandoned: row['abandoned'].to_i } }
      end

      # The NULL bucket holds conversations not resolved yet; the monthly
      # metrics line is by resolve month, so it is not a point on it.
      def serialize_metrics_monthly(rows)
        rows.reject { |row| row['resolved_month'].nil? }
            .sort_by { |row| row['resolved_month'].to_s }
            .map do |row|
              { bucket: row['resolved_month'].to_s, total: row['total'].to_i,
                avg_wait_sec: row['avg_wait_sec'].to_f,
                avg_operational_wait_sec: row['avg_operational_wait_sec'].to_f,
                avg_first_response_sec: row['avg_frt_sec'].to_f, avg_handle_time_sec: row['avg_handle_time_sec'].to_f }
            end
      end
    end
  end
end
