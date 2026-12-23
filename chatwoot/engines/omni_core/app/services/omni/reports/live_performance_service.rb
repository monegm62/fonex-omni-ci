# frozen_string_literal: true

module Omni
  module Reports
    class LivePerformanceService
      include LivePerformanceFilters
      include ReportDetailRows

      TABS = %w[overall routed misses transfers manual_joined abandoned metrics].freeze
      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100

      def initialize(scope:)
        @scope = scope
      end

      # export_limit returns only the rows of one table, all of them up to the
      # limit: the tab's main table, or the Handled table with export_table: :handled.
      def call(params = {}, export_limit: nil, export_table: :rows)
        tab = TABS.include?(params[:tab].to_s) ? params[:tab].to_s : 'overall'
        start_utc, end_utc, local_date = @scope.day_range_utc(params[:date])
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = resolve_per_page(params[:per_page], export_limit)

        aggregates = fetch_aggregates(start_utc, end_utc, params)
        rows, total = fetch_tab_rows(tab, start_utc, end_utc, params, page: page, per_page: per_page,
                                                                      aggregates: aggregates)
        return { rows: rows, total: total } if export_limit && export_table != :handled

        # The Handled table pages on its own (work order R8 F4).
        handled_page = export_limit ? 1 : [params[:handled_page].to_i, 1].max
        handled_rows, handled_total = fetch_handled_rows(tab, start_utc, end_utc, params,
                                                         page: handled_page, per_page: per_page, aggregates: aggregates)
        return { rows: handled_rows, total: handled_total } if export_limit

        {
          tab: tab,
          date: local_date.iso8601,
          timezone: @scope.timezone,
          notice: "Today only (Midnight to Current Time, #{@scope.timezone})",
          kpis: merge_event_kpis(aggregates[:kpi_row], fetch_event_kpi_counts(start_utc, end_utc, params)),
          series: aggregates[:series],
          by_channel: aggregates[:by_channel],
          by_platform: aggregates[:by_platform],
          by_workgroup: aggregates[:by_workgroup],
          by_day_hour: aggregates[:by_day_hour],
          by_agent: agent_score_rows(tab, start_utc, end_utc, params, aggregates),
          rows: rows,
          handled_rows: handled_rows,
          handled_pagination: pagination(handled_page, per_page, handled_total),
          pagination: pagination(page, per_page, total)
        }
      end

      private

      def resolve_per_page(raw, export_limit)
        return export_limit if export_limit

        raw.to_i.between?(1, MAX_PER_PAGE) ? raw.to_i : DEFAULT_PER_PAGE
      end

      # KPIs, the hourly series and the platform/channel/queue
      # breakdowns in one grouping-sets pass over today's conversations
      # (LiveAggregates, work order R7 B9).
      def fetch_aggregates(start_utc, end_utc, params)
        cte_sql, binds, wg_where, wg_binds = build_base_query(start_utc, end_utc, params)
        wg_clauses = wg_where.empty? ? [] : [wg_where.delete_prefix('WHERE ')]
        LiveAggregates.new(scope: @scope).call(cte_sql, binds, [wg_clauses, wg_binds])
      end

      # Returns [cte_sql, binds, workgroup_where_sql, workgroup_binds] for
      # the ConversationMetrics base CTE filtered by the live params.
      def build_base_query(start_utc, end_utc, params)
        conv_clauses, conv_binds = build_conv_clauses(params)
        cte_sql, binds = ConversationMetrics.base_cte(
          account_id: @scope.account.id, start_utc: start_utc, end_utc: end_utc,
          conv_clauses: conv_clauses, conv_binds: conv_binds
        )
        wg_clauses = []
        wg_binds = []
        @scope.append_workgroup_scope(wg_clauses, wg_binds, 'b.workgroup_id', requested_wg_id: params[:workgroup_id])
        wg_where = wg_clauses.empty? ? '' : "WHERE #{wg_clauses.join(' AND ')}"
        [cte_sql, binds, wg_where, wg_binds]
      end

      def fetch_tab_rows(tab, start_utc, end_utc, params, page:, per_page:, aggregates:)
        case tab
        when 'overall', 'metrics'
          fetch_conversation_rows(start_utc, end_utc, params, nil, page, per_page,
                                  total: aggregates[:kpi_row]['total'].to_i)
        when 'routed'
          fetch_conversation_rows(start_utc, end_utc, params, 'b.is_routed = TRUE', page, per_page,
                                  total: aggregates[:kpi_row]['routed'].to_i)
        when 'abandoned'
          fetch_conversation_rows(start_utc, end_utc, params, 'b.is_abandoned = TRUE', page, per_page,
                                  total: aggregates[:kpi_row]['abandoned'].to_i)
        when 'misses' then fetch_event_rows(%w[handover_timeout], start_utc, end_utc, params, page, per_page)
        when 'transfers' then fetch_event_rows(%w[transferred_agent transferred_workgroup], start_utc, end_utc, params, page, per_page)
        when 'manual_joined' then fetch_event_rows(%w[manual_joined], start_utc, end_utc, params, page, per_page)
        else [[], 0]
        end
      end

      # The Handled Conversations Details table shares the Routed tab
      # with Assigned details; its rows are fetched only there so other
      # tabs (and the load-spec overall call) pay nothing for it.
      def fetch_handled_rows(tab, start_utc, end_utc, params, page:, per_page:, aggregates:)
        return [[], 0] unless tab == 'routed'

        fetch_conversation_rows(start_utc, end_utc, params, 'b.is_handled_by_agent = TRUE', page, per_page,
                                total: aggregates[:kpi_row]['handled'].to_i)
      end

      # Agent Score Board rows: the by_agent breakdown, with the
      # missed/transferred/avg-CSAT supplements merged on the Routed tab
      # (the only tab that shows the board).
      def agent_score_rows(tab, start_utc, end_utc, params, aggregates)
        return aggregates[:by_agent] unless tab == 'routed'

        merge_agent_score_extras(aggregates[:by_agent],
                                 fetch_agent_event_counts(start_utc, end_utc, params),
                                 fetch_agent_csat_averages(start_utc, end_utc, params))
      end

      def pagination(page, per_page, total)
        { page: page, per_page: per_page, total: total,
          total_pages: total.zero? ? 1 : (total.to_f / per_page).ceil }
      end
    end
  end
end
