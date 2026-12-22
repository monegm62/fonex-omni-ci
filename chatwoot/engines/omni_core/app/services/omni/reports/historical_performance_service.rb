# frozen_string_literal: true

module Omni
  module Reports
    class HistoricalPerformanceService
      include FilterClauses
      include ReportDetailRows

      GRANULARITIES = %w[day week month].freeze
      TABS = %w[overall routed misses transfers manual_joined abandoned metrics].freeze
      # Tabs that show the misses/transfers/manual-joined scalars (R7 B11).
      EVENT_KPI_TABS = %w[routed misses transfers manual_joined].freeze
      # Grouping sets each tab shows (review of phases 4-6 H1, from the
      # reference structure in omni-web reportStructure.ts). The KPI row is
      # always computed; Metrics alone also keeps the trend of the chosen
      # granularity, which its CSV/XLSX export writes (aggregate_sets).
      TAB_SETS = {
        'overall' => %i[kpi daily weekly monthly by_channel by_platform by_day_hour],
        'routed' => %i[kpi by_agent],
        'misses' => %i[kpi], 'transfers' => %i[kpi], 'manual_joined' => %i[kpi],
        'abandoned' => %i[kpi by_channel abandoned_daily abandoned_weekly abandoned_monthly],
        'metrics' => %i[kpi by_workgroup by_channel by_platform by_day_hour metrics_monthly]
      }.freeze
      TREND_SETS = { 'day' => :daily, 'week' => :weekly, 'month' => :monthly }.freeze
      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100

      def initialize(scope:)
        @scope = scope
      end

      # export_limit: the detail tables come back whole (first page, up to the limit).
      # all_sets: a card export may name any series whatever the tab: that one (params[:card]), else all.
      def call(params = {}, export_limit: nil, all_sets: false)
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        granularity = GRANULARITIES.include?(params[:granularity].to_s) ? params[:granularity].to_s : 'day'
        tab = TABS.include?(params[:tab].to_s) ? params[:tab].to_s : 'overall'
        aggregates = fetch_aggregates(start_utc, end_utc, params, aggregate_sets(tab, granularity, all_sets, params[:card]))
        page, per_page = export_limit ? [1, export_limit] : resolve_pagination(params)
        params = params.merge(handled_page: 1) if export_limit
        rows, total, handled_rows, handled_total =
          fetch_detail_rows(tab, start_utc, end_utc, params, page: page, per_page: per_page, aggregates: aggregates)

        {
          tab: tab,
          from: from_date.iso8601, to: to_date.iso8601,
          granularity: granularity, timezone: @scope.timezone,
          kpis: serialize_kpis(aggregates[:kpi_row], event_kpis(tab, start_utc, end_utc, params)),
          trend: aggregates[:trends][TREND_SETS[granularity]],
          **aggregates.slice(:trends, :abandoned_trends, :by_channel, :by_workgroup, :by_platform, :by_day_hour,
                             :metrics_monthly),
          by_agent: agent_score_rows(tab, start_utc, end_utc, params, aggregates),
          rows: rows,
          pagination: pagination(page, per_page, total),
          handled_rows: handled_rows,
          handled_pagination: pagination(handled_page(params), per_page, handled_total)
        }
      end

      private

      # Detail tables (R7 B12): paginated rows only on the tabs that show
      # them — Assigned + Handled on Routed, event rows on
      # Misses/Transfers/Manual Joined, abandoned conversations on
      # Abandoned. Overall/Metrics (and the load-spec overall call) pay
      # nothing for the extra base pass.
      def fetch_detail_rows(tab, start_utc, end_utc, params, page:, per_page:, aggregates:)
        kpi = aggregates[:kpi_row]
        case tab
        when 'routed'
          rows, total = fetch_conversation_rows(start_utc, end_utc, params, 'b.is_routed = TRUE',
                                                page, per_page, total: kpi['routed'].to_i)
          # The Handled table pages on its own (work order R8 F4).
          handled, handled_total = fetch_conversation_rows(start_utc, end_utc, params,
                                                           'b.is_handled_by_agent = TRUE',
                                                           handled_page(params), per_page, total: kpi['handled'].to_i)
          [rows, total, handled, handled_total]
        when 'abandoned'
          rows, total = fetch_conversation_rows(start_utc, end_utc, params, 'b.is_abandoned = TRUE',
                                                page, per_page, total: kpi['abandoned'].to_i)
          [rows, total, [], 0]
        when 'misses', 'transfers', 'manual_joined'
          types = { 'misses' => %w[handover_timeout],
                    'transfers' => %w[transferred_agent transferred_workgroup],
                    'manual_joined' => %w[manual_joined] }[tab]
          rows, total = fetch_event_rows(types, start_utc, end_utc, params, page, per_page)
          [rows, total, [], 0]
        else
          [[], 0, [], 0]
        end
      end

      # Same contract as Live's build_base_query, for ReportDetailRows.
      def build_base_query(start_utc, end_utc, params)
        conv_clauses, conv_binds = build_conv_filters(params)
        cte_sql, binds = ConversationMetrics.base_cte(
          account_id: @scope.account.id, start_utc: start_utc, end_utc: end_utc,
          conv_clauses: conv_clauses, conv_binds: conv_binds
        )
        wg_clauses, wg_binds = build_workgroup_filter(params)
        wg_where = wg_clauses.empty? ? '' : "WHERE #{wg_clauses.join(' AND ')}"
        [cte_sql, binds, wg_where, wg_binds]
      end

      def aggregate_sets(tab, granularity, all_sets, card)
        return card_sets(card, granularity) if all_sets

        # Only Metrics adds the trend its export writes (Overall already shows all
        # three); the other tabs export their detail tables and show no trend.
        tab == 'metrics' ? TAB_SETS[tab] + [TREND_SETS[granularity]] : TAB_SETS[tab]
      end

      # Card keys are response paths: `trends.daily`, `abandoned_trends.daily`, `kpis`, `by_agent`.
      # Every set at once groups nearly row by row (HistoricalAggregates), so ask for the named one.
      def card_sets(card, granularity)
        name = card.to_s.delete_prefix('trends.').sub('abandoned_trends.', 'abandoned_')
        set = { 'kpis' => :kpi, 'trend' => TREND_SETS[granularity] }.fetch(name) { name.to_sym }
        all = HistoricalAggregates::GROUPING_SETS.keys
        all.include?(set) ? [set] : all
      end

      def handled_page(params)
        [params[:handled_page].to_i, 1].max
      end

      def resolve_pagination(params)
        per_page = params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE
        [[params[:page].to_i, 1].max, per_page]
      end

      def pagination(page, per_page, total)
        { page: page, per_page: per_page, total: total,
          total_pages: total.zero? ? 1 : (total.to_f / per_page).ceil }
      end

      def fetch_aggregates(start_utc, end_utc, params, sets)
        HistoricalAggregates.new(scope: @scope).call(
          start_utc, end_utc,
          conv_filters: build_conv_filters(params),
          workgroup_filter: build_workgroup_filter(params),
          sets: sets
        )
      end

      def build_conv_filters(params)
        clauses = []
        binds = []
        append_day_hour_filter(clauses, binds, 'c.created_at', params[:day_hour])
        append_text_filter(clauses, binds, 'i.channel_type', params[:platform])
        append_id_filter(clauses, binds, 'c.inbox_id', params[:channel_id])
        @scope.append_agent_scope(clauses, binds, 'c.assignee_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        append_id_filter(clauses, binds, 'c.display_id', params[:session_id])
        [clauses, binds]
      end

      def build_workgroup_filter(params)
        clauses = []
        binds = []
        @scope.append_workgroup_scope(clauses, binds, 'b.workgroup_id', requested_wg_id: params[:workgroup_id])
        [clauses, binds]
      end

      # Event scalars are fetched only on the tabs that show them, so
      # the overall/metrics calls (and the load-spec overall call) pay
      # nothing for the extra event scan.
      def event_kpis(tab, start_utc, end_utc, params)
        return nil unless EVENT_KPI_TABS.include?(tab)

        fetch_event_kpi_counts(start_utc, end_utc, params)
      end

      # Agent Score Board missed/transferred/avg-CSAT supplements, merged
      # only on the Routed tab that shows the board (same definitions as
      # Live B10).
      def agent_score_rows(tab, start_utc, end_utc, params, aggregates)
        return aggregates[:by_agent] unless tab == 'routed'

        merge_agent_score_extras(aggregates[:by_agent],
                                 fetch_agent_event_counts(start_utc, end_utc, params),
                                 fetch_agent_csat_averages(start_utc, end_utc, params))
      end

      def serialize_kpis(kpi_row, ev_counts = nil)
        total = kpi_row['total'].to_i
        resolved = kpi_row['resolved'].to_i
        {
          total_conversations: total,
          routed_conversations: kpi_row['routed'].to_i,
          handled_conversations: kpi_row['handled'].to_i,
          operational_routed_conversations: kpi_row['operational_routed'].to_i,
          resolved_conversations: resolved,
          abandoned_conversations: kpi_row['abandoned'].to_i,
          resolution_rate_pct: total.positive? ? ((resolved.to_f / total) * 100.0).round(1) : 0.0,
          avg_first_response_sec: kpi_row['avg_frt_sec']&.to_f,
          avg_resolution_sec: kpi_row['avg_resolution_sec']&.to_f,
          avg_handle_time_sec: kpi_row['avg_handle_time_sec']&.to_f,
          avg_wait_sec: kpi_row['avg_wait_sec']&.to_f,
          avg_operational_wait_sec: kpi_row['avg_operational_wait_sec']&.to_f
        }.merge(event_kpi_fields(ev_counts))
      end

      def event_kpi_fields(ev_counts)
        return {} unless ev_counts

        { misses_count: ev_counts[:misses], misses_impacted_count: ev_counts[:misses_impacted],
          transfers_count: ev_counts[:transfers], manual_joined_count: ev_counts[:manual_joined] }
      end
    end
  end
end
