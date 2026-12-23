# frozen_string_literal: true

module Omni
  module Reports
    # The Live aggregates pass (work order R7 B9): one grouping-sets query
    # over the ConversationMetrics base producing the KPI row, the Day
    # Hour series and the Conversations / Metrics Performance breakdowns
    # by platform, channel and queue, with the operational (working
    # hours) split Historical got in B5. Split from
    # LivePerformanceService for class length, mirroring
    # HistoricalAggregates; the service owns params, event KPIs and rows.
    class LiveAggregates
      include GroupingSets
      include OperationalWindow
      include BreakdownRows

      # Dimensions of the single aggregates pass, in GROUPING() order.
      DIMENSIONS = %i[hour inbox platform workgroup agent].freeze
      GROUPING_SETS = {
        kpi: [], by_hour: %i[hour], by_channel: %i[inbox],
        by_platform: %i[platform], by_workgroup: %i[workgroup], by_agent: %i[agent]
      }.freeze

      def initialize(scope:)
        @scope = scope
      end

      def call(cte_sql, binds, workgroup_filter)
        wg_clauses, wg_binds = workgroup_filter
        dims = dimension_sql
        rows = @scope.exec_query(aggregates_sql(cte_sql, dims, wg_clauses),
                                 aggregates_binds(binds, dims, wg_binds))
        serialize_aggregates(partition_rows(rows))
      end

      private

      def aggregates_sql(cte_sql, dims, wg_clauses)
        <<~SQL
          #{cte_sql}
          SELECT
            GROUPING(#{dimension_list(dims)}) AS grouping_mask,
            #{dimension_aliases(dims)},
            #{aggregate_columns_sql}
          FROM base b
          #{inboxes_join_sql}
          #{wg_clauses.empty? ? '' : "WHERE #{wg_clauses.join(' AND ')}"}
          GROUP BY GROUPING SETS (#{grouping_sets_sql(dims)})
        SQL
      end

      # Binds in textual order: the CTE, the dimension expressions in the
      # SELECT list (GROUPING arguments, then the same expressions
      # aliased), the workgroup filter, then the dimension expressions
      # again in GROUP BY. The hour dimension binds the workspace timezone.
      def aggregates_binds(cte_binds, dims, wg_binds)
        [*cte_binds, *timezone_binds(dims, 2), *wg_binds, *timezone_binds(dims, 1)]
      end

      def dimension_sql
        {
          hour: "EXTRACT(HOUR FROM ((b.created_at AT TIME ZONE 'UTC') AT TIME ZONE ?))::integer",
          inbox: 'b.inbox_id', platform: 'i.channel_type', workgroup: 'b.workgroup_id', agent: 'b.assignee_id'
        }
      end

      def serialize_aggregates(grouped)
        {
          kpi_row: grouped[:kpi].first || {},
          series: serialize_hour_series(grouped[:by_hour]),
          by_day_hour: serialize_day_hours(grouped[:by_hour]),
          by_channel: serialize_breakdown(grouped[:by_channel], 'inbox', inbox_names),
          by_platform: serialize_platforms(grouped[:by_platform]),
          by_workgroup: serialize_breakdown(grouped[:by_workgroup], 'workgroup', workgroup_names),
          by_agent: serialize_breakdown(grouped[:by_agent], 'agent', agent_names(grouped[:by_agent]))
        }
      end

      def serialize_hour_series(rows)
        by_hour = rows.each_with_object({}) { |row, h| h[row['hour'].to_i] = row }
        (0..23).map do |hour|
          row = by_hour[hour] || {}
          { hour: hour, label: format('%02d:00', hour), total: row['total'].to_i,
            routed: row['routed'].to_i, handled: row['handled'].to_i,
            resolved: row['resolved'].to_i, abandoned: row['abandoned'].to_i }
        end
      end
    end
  end
end
