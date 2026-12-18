# frozen_string_literal: true

module Omni
  module Reports
    # Sales Insights (06-sales-insights.md, work order R7 B7): one unified
    # row per sale signal, UNION of
    #   * omni.conversation_insights — AI-extracted classification (Type),
    #     abandoned-order root cause, lead score and sales value mentioned
    #     in the conversation (filled by the Phase 7 nightly extraction,
    #     docs/questions.md Q-SALES-AI; empty until then), and
    #   * omni.sales_orders via analytics.sales_fact — ingested orders,
    #     which count as confirmed sales; their Type / Root Cause / Lead
    #     Score still read the ingested metadata keys of the same names.
    # Every card (scalars, both donuts, the lines, the queue row chart and
    # the Conversations table) and every filter (Date, Type, Root Cause,
    # Lead Score, Platforms) reads this single unified source, so the
    # numbers can never disagree between cards. An insight row is dated by
    # its conversation's created_at (the reference dims=createdat); an
    # order row by ordered_at. Sales value counts only when confirmed:
    # confirmed/paid orders, and insights carrying a mentioned value.
    class SalesInsightsService
      include FilterClauses
      include SalesInsightsSource
      include SalesConversationTotals

      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100

      def initialize(scope:)
        @scope = scope
      end

      def call(params = {}, export_limit: nil)
        start_utc, end_utc, from_date, to_date = @scope.date_range_utc(params[:from], params[:to], default_days: 30)
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        per_page = export_limit || (params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE)
        cte_sql, binds = unified_cte(start_utc, end_utc, params)

        kpi_row = fetch_kpi_row(cte_sql, binds)
        kpi_row['total_conversations'] = count_scoped_conversations(start_utc, end_utc, params) unless export_limit
        total_rows = kpi_row['total_rows'].to_i
        rows = fetch_rows(cte_sql, binds, page: page, per_page: per_page)
        return { rows: rows, total: total_rows } if export_limit

        {
          from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone,
          kpis: serialize_kpis(kpi_row),
          classification: fetch_grouped(cte_sql, binds, 'classification'),
          root_causes: fetch_grouped(cte_sql, binds, 'root_cause'),
          confirmed_sales_daily: fetch_daily(cte_sql, binds, 'COUNT(*) FILTER (WHERE sales_value_cents IS NOT NULL)'),
          sales_timeline: fetch_daily(cte_sql, binds, 'COALESCE(SUM(main_value_cents), 0)'),
          average_daily_sales: fetch_daily(cte_sql, binds, 'COALESCE(ROUND(AVG(main_value_cents)), 0)'),
          by_queue: fetch_by_queue(cte_sql, binds),
          by_channel: fetch_by_channel(cte_sql, binds),
          by_label: fetch_by_label(cte_sql, binds),
          orders: rows,
          pagination: {
            page: page, per_page: per_page, total: total_rows,
            total_pages: total_rows.zero? ? 1 : (total_rows.to_f / per_page).ceil
          }
        }
      end

      private

      def fetch_kpi_row(cte_sql, binds)
        @scope.exec_query(<<~SQL.squish, binds).first || {}
          #{cte_sql}
          SELECT
            COUNT(*) AS total_rows,
            COUNT(*) FILTER (WHERE source = 'order') AS order_rows,
            COUNT(*) FILTER (WHERE sales_value_cents IS NOT NULL) AS converted_rows,
            COALESCE(SUM(main_value_cents), 0) AS gross_revenue_cents,
            MIN(main_value_cents) AS minimum_sales_value_cents,
            ROUND(AVG(main_value_cents)) AS average_sales_value_cents,
            (SELECT currency FROM mc) AS currency,
            COUNT(DISTINCT conversation_id) FILTER (WHERE sales_value_cents IS NOT NULL)
              AS converted_conversations
          FROM u
        SQL
      end

      def serialize_kpis(kpi_row)
        total_rows = kpi_row['total_rows'].to_i
        converted = kpi_row['converted_rows'].to_i
        gross_cents = kpi_row['gross_revenue_cents'].to_i
        total_convs = kpi_row['total_conversations'].to_i
        converted_convs = kpi_row['converted_conversations'].to_i
        average_cents = kpi_row['average_sales_value_cents']&.to_i
        {
          total_orders: total_rows,
          order_rows: kpi_row['order_rows'].to_i,
          converted_orders: converted,
          gross_revenue_cents: gross_cents,
          avg_order_value_cents: average_cents || 0,
          minimum_sales_value_cents: kpi_row['minimum_sales_value_cents']&.to_i,
          average_sales_value_cents: average_cents,
          currency: kpi_row['currency'],
          converted_conversations: converted_convs,
          total_conversations: total_convs,
          conversion_rate_pct: conversion_rate_pct(converted_convs, total_convs)
        }
      end

      # Sales are dated by the order, the denominator by the conversation,
      # so an order placed in the window for an older conversation can push
      # the ratio past 100 %: it is capped.
      def conversion_rate_pct(converted, total)
        total.positive? ? [((converted.to_f / total) * 100.0).round(2), 100.0].min : 0.0
      end

      def fetch_grouped(cte_sql, binds, column)
        rows = @scope.exec_query(<<~SQL.squish, binds)
          #{cte_sql}
          SELECT #{column} AS label, COUNT(*) AS cnt FROM u
          WHERE NULLIF(btrim(#{column}), '') IS NOT NULL
          GROUP BY 1 ORDER BY cnt DESC, label LIMIT 25
        SQL
        rows.map { |r| { label: r['label'], count: r['cnt'].to_i } }
      end

      def fetch_daily(cte_sql, binds, metric_sql)
        rows = @scope.exec_query(<<~SQL.squish, [*binds, @scope.timezone])
          #{cte_sql}
          SELECT ((occurred_at AT TIME ZONE 'UTC') AT TIME ZONE ?)::date AS bucket,
                 #{metric_sql} AS value
          FROM u GROUP BY 1 ORDER BY 1
        SQL
        rows.map { |r| { date: r['bucket'].to_s, value: r['value'].to_i } }
      end

      def fetch_by_queue(cte_sql, binds)
        rows = @scope.exec_query(<<~SQL.squish, binds)
          #{cte_sql}
          SELECT COALESCE(workgroup_name, 'Unassigned') AS queue, COUNT(*) AS cnt,
                 COALESCE(SUM(main_value_cents), 0) AS value_cents
          FROM u GROUP BY 1 ORDER BY value_cents DESC, queue LIMIT 25
        SQL
        rows.map { |r| { queue: r['queue'], count: r['cnt'].to_i, value_cents: r['value_cents'].to_i } }
      end

      def fetch_by_channel(cte_sql, binds)
        rows = @scope.exec_query(<<~SQL.squish, binds)
          #{cte_sql}
          SELECT COALESCE(channel_name, source_platform) AS channel, COUNT(*) AS orders,
                 COALESCE(SUM(main_value_cents), 0) AS revenue_cents
          FROM u GROUP BY 1 ORDER BY revenue_cents DESC LIMIT 25
        SQL
        rows.map { |r| { channel: r['channel'], orders: r['orders'].to_i, revenue_cents: r['revenue_cents'].to_i } }
      end

      def fetch_by_label(cte_sql, binds)
        rows = @scope.exec_query(<<~SQL.squish, binds)
          #{cte_sql}
          SELECT lbl AS label, COUNT(*) AS orders,
                 COALESCE(SUM(main_value_cents), 0) AS revenue_cents
          FROM u, LATERAL unnest(conversation_labels) AS lbl
          GROUP BY 1 ORDER BY revenue_cents DESC LIMIT 25
        SQL
        rows.map { |r| { label: r['label'], orders: r['orders'].to_i, revenue_cents: r['revenue_cents'].to_i } }
      end

      def fetch_rows(cte_sql, binds, page:, per_page:)
        rows = @scope.exec_query(<<~SQL.squish, [*binds, per_page, (page - 1) * per_page])
          #{cte_sql}
          SELECT source, row_id, external_order_id, source_platform, platform, status, currency,
                 sales_value_cents, amount_cents, campaign_ref, occurred_at, conversation_id, display_id,
                 channel_name, agent_name, contact_name, classification, root_cause, lead_score,
                 workgroup_name
          FROM u ORDER BY occurred_at DESC, source, row_id DESC LIMIT ? OFFSET ?
        SQL
        rows.map { |row| serialize_row(row) }
      end

      def serialize_row(row)
        {
          id: row['row_id'].to_i, source: row['source'], external_order_id: row['external_order_id'],
          source_platform: row['source_platform'], platform: row['platform'], status: row['status'],
          currency: row['currency'], amount_cents: row['amount_cents'].to_i,
          sales_value_cents: row['sales_value_cents']&.to_i,
          campaign_ref: row['campaign_ref'], ordered_at: row['occurred_at'],
          conversation_id: row['conversation_id']&.to_i, session_id: row['display_id']&.to_i,
          channel_name: row['channel_name'], agent_name: row['agent_name'], contact_name: row['contact_name'],
          classification: row['classification'], root_cause: row['root_cause'], lead_score: row['lead_score'],
          queue: row['workgroup_name']
        }
      end
    end
  end
end
