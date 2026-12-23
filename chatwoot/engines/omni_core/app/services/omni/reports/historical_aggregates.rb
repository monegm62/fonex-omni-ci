# frozen_string_literal: true

module Omni
  module Reports
    # The Historical aggregates pass (work order R7 B5): one grouping-sets
    # query over the ConversationMetrics base producing every chart
    # series of the dashboard. Split from HistoricalPerformanceService
    # for class length; the service owns params and KPIs.
    #
    # It aggregates twice (load spec: about 50k rows against 200 ms): the
    # rows are first grouped by the finest keys the active sets need, with
    # counts and sums, and the grouping sets then run over those few hundred
    # groups. Averages are sum / count of the rows, never an average of
    # group averages.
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

      # Keys of the first pass => the dimensions derived from each. The local
      # hour fixes the local day, week, month and hour of day.
      KEY_DIMENSIONS = {
        inbox_id: %i[inbox], workgroup_id: %i[workgroup], assignee_id: %i[agent], platform: %i[platform],
        created_hour: %i[day week month hour],
        abandoned_on: %i[abandoned_day abandoned_week abandoned_month], resolved_month: %i[resolved_month]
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
        keys = active_keys
        rows = @scope.exec_query(aggregates_sql(cte_sql, keys, wg_clauses),
                                 aggregates_binds(binds, keys, wg_binds))
        serialize_aggregates(partition_rows(rows))
      end

      private

      def active_grouping_sets
        @active_sets
      end

      def active_keys
        key_sql.slice(*KEY_DIMENSIONS.select { |_key, dims| dims.intersect?(grouping_dimensions) }.keys)
      end

      def aggregates_sql(cte_sql, keys, wg_clauses)
        dims = dimension_sql
        <<~SQL
          #{cte_sql}
          SELECT
            #{grouping_mask_sql(dims)} AS grouping_mask,
            #{dimension_select_sql(dims)}
            #{rollup_columns_sql}
          FROM (#{partials_sql(keys, wg_clauses)}) p
          GROUP BY GROUPING SETS (#{grouping_sets_sql(dims)})
        SQL
      end

      # The first pass. Keys are grouped by position, so each one (and its
      # timezone bind) is written once.
      def partials_sql(keys, wg_clauses)
        <<~SQL
          SELECT #{keys.map { |key, sql| "#{sql} AS #{key}, " }.join}#{partial_columns_sql}
          FROM base b
          #{inboxes_join_sql}
          #{wg_clauses.empty? ? '' : "WHERE #{wg_clauses.join(' AND ')}"}
          #{keys.empty? ? '' : "GROUP BY #{(1..keys.size).to_a.join(', ')}"}
        SQL
      end

      def partial_columns_sql
        counts = count_conditions.map { |name, condition| "COUNT(*)#{filter_sql(condition)} AS #{name}" }
        sums = average_sources.map do |name, (column, condition)|
          "SUM(#{column})#{filter_sql(condition)} AS #{name}_sum, " \
            "COUNT(#{column})#{filter_sql(condition)} AS #{name}_count"
        end
        (counts + sums).join(",\n")
      end

      # The columns of aggregate_columns_sql (BreakdownRows), from the first pass.
      def rollup_columns_sql
        counts = count_conditions.keys.map { |name| "COALESCE(SUM(p.#{name}), 0)::bigint AS #{name}" }
        averages = average_sources.keys.map do |name|
          "ROUND((SUM(p.#{name}_sum) / NULLIF(SUM(p.#{name}_count), 0))::numeric, 1) AS avg_#{name}_sec"
        end
        (counts + averages).join(",\n")
      end

      # Binds in textual order: the CTE, the timezone of each local-time key,
      # then the workgroup filter.
      def aggregates_binds(cte_binds, keys, wg_binds)
        [*cte_binds, *([@scope.timezone] * keys.values.count { |sql| sql.include?('?') }), *wg_binds]
      end

      def key_sql
        local = ->(col) { "((#{col} AT TIME ZONE 'UTC') AT TIME ZONE ?)" }
        # Abandon time exists only for abandoned conversations; a
        # completed-unassigned entry counts as abandoned at completion.
        abandoned_at = '(CASE WHEN b.is_abandoned ' \
                       'THEN COALESCE(b.latest_abandoned_at, b.latest_completed_at) END)'
        {
          inbox_id: 'b.inbox_id', workgroup_id: 'b.workgroup_id', assignee_id: 'b.assignee_id',
          platform: 'i.channel_type', created_hour: "date_trunc('hour', #{local.call('b.created_at')})",
          abandoned_on: "#{local.call(abandoned_at)}::date",
          resolved_month: "date_trunc('month', #{local.call('b.resolved_at')})::date"
        }
      end

      # The grouping-set dimensions, from the first pass's keys.
      def dimension_sql
        # ::timestamp keeps date_trunc off the timestamptz overload for a date key.
        bucket = ->(unit, key) { "date_trunc('#{unit}', #{key}::timestamp)::date" }
        {
          inbox: 'p.inbox_id', workgroup: 'p.workgroup_id', agent: 'p.assignee_id', platform: 'p.platform',
          day: 'p.created_hour::date', week: bucket.call('week', 'p.created_hour'),
          month: bucket.call('month', 'p.created_hour'),
          hour: 'EXTRACT(HOUR FROM p.created_hour)::integer',
          abandoned_day: 'p.abandoned_on', abandoned_week: bucket.call('week', 'p.abandoned_on'),
          abandoned_month: bucket.call('month', 'p.abandoned_on'), resolved_month: 'p.resolved_month'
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
