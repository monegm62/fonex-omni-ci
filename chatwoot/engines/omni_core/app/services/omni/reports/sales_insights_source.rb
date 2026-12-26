# frozen_string_literal: true

module Omni
  module Reports
    # The unified UNION source behind Sales Insights (R7 B7):
    # omni.conversation_insights UNION omni.sales_orders (via
    # analytics.sales_fact), tenant + date bounds pushed into both
    # branches, reference/scope filters applied once on top. Extracted
    # from SalesInsightsService for the class-length limit.
    # A conversation that has both an AI insight value and a confirmed/paid
    # order counts once: the insight row keeps its classification but its
    # sale value is dropped in favour of the order (work order R8 B5).
    module SalesInsightsSource
      # Money is never summed across currencies (work order R8 B6). `mc` is
      # the main currency of the filtered rows (the one most sales use);
      # `main_value_cents` is the sale value only when the row is in that
      # currency (a row without a currency counts as the main one). Every
      # money card reads main_value_cents; rows in other currencies stay
      # visible in the table with their own currency.
      MAIN_CURRENCY_SQL = <<~SQL.squish
        mc AS (SELECT currency FROM u0 WHERE sales_value_cents IS NOT NULL AND currency IS NOT NULL
               GROUP BY currency ORDER BY COUNT(*) DESC, currency LIMIT 1),
        u AS (SELECT u0.*,
                     CASE WHEN u0.currency IS NULL OR u0.currency = (SELECT currency FROM mc)
                          THEN u0.sales_value_cents END AS main_value_cents
              FROM u0)
      SQL

      private

      # The unified UNION source with tenant + date bounds pushed into both
      # branches, then the reference/scope filters applied once on top.
      def unified_cte(start_utc, end_utc, params)
        binds = [@scope.account.id, start_utc, end_utc, @scope.account.id, start_utc, end_utc]
        clauses = []
        @scope.append_workgroup_scope(clauses, binds, 'workgroup_id', requested_wg_id: params[:workgroup_id])
        @scope.append_agent_scope(clauses, binds, 'agent_id', requested_agent_id: params[:agent_id]) if params[:agent_id].present?
        append_optional_filters(clauses, binds, params)
        where = clauses.empty? ? '' : " WHERE #{clauses.join(' AND ')}"
        sql = "WITH unified AS (#{orders_branch} UNION ALL #{insights_branch}), " \
              "u0 AS (SELECT * FROM unified#{where}), #{MAIN_CURRENCY_SQL}"
        [sql, binds]
      end

      def orders_branch
        <<~SQL.squish
          SELECT 'order' AS source, sf.order_id AS row_id, sf.conversation_id, sf.display_id,
                 sf.ordered_at AS occurred_at,
                 COALESCE(NULLIF(btrim(o.metadata->>'type'), ''),
                          CASE WHEN sf.status IN ('confirmed', 'paid') THEN 'confirmed_sale' ELSE sf.status END)
                   AS classification,
                 NULLIF(btrim(o.metadata->>'root_cause'), '') AS root_cause,
                 NULLIF(btrim(o.metadata->>'lead_score'), '') AS lead_score,
                 CASE WHEN sf.status IN ('confirmed', 'paid') THEN sf.amount_cents END AS sales_value_cents,
                 sf.amount_cents AS amount_cents,
                 sf.currency, sf.platform, sf.source_platform, sf.channel_name,
                 sf.workgroup_id, sf.workgroup_name, sf.agent_id, sf.agent_name, sf.contact_name,
                 sf.status, sf.external_order_id, sf.campaign_ref, sf.inbox_id, sf.conversation_labels
          FROM analytics.sales_fact sf
          INNER JOIN omni.sales_orders o ON o.id = sf.order_id AND o.account_id = sf.account_id
          WHERE sf.account_id = ? AND sf.ordered_at >= ? AND sf.ordered_at < ?
        SQL
      end

      def insights_branch
        <<~SQL.squish
          SELECT 'insight' AS source, ci.id AS row_id, ci.conversation_id, c.display_id,
                 c.created_at AS occurred_at, ci.classification, ci.root_cause,
                 ci.lead_score::text AS lead_score,
                 CASE WHEN paid.conversation_id IS NULL THEN ci.sales_value_cents END AS sales_value_cents,
                 ci.sales_value_cents AS amount_cents, ci.currency,
                 i.channel_type AS platform, i.channel_type AS source_platform, i.name AS channel_name,
                 #{WorkgroupSql::ID_SQL} AS workgroup_id,
                 #{WorkgroupSql::NAME_SQL} AS workgroup_name,
                 c.assignee_id AS agent_id, usr.name AS agent_name, ct.name AS contact_name,
                 ci.classification AS status, NULL AS external_order_id,
                 NULLIF(c.custom_attributes ->> 'campaign_id', '') AS campaign_ref,
                 c.inbox_id, COALESCE(lbl.label_names, ARRAY[]::text[]) AS conversation_labels
          FROM omni.conversation_insights ci
          INNER JOIN public.conversations c ON c.id = ci.conversation_id AND c.account_id = ci.account_id
          LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = ci.account_id
          LEFT JOIN public.users usr ON usr.id = c.assignee_id
          LEFT JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = ci.account_id
          #{WorkgroupSql.joins_sql(account_sql: 'ci.account_id', conversation_id_sql: 'ci.conversation_id', team_id_sql: 'c.team_id')}
          LEFT JOIN LATERAL (
            SELECT array_agg(DISTINCT t.name) AS label_names
            FROM public.taggings tg INNER JOIN public.tags t ON t.id = tg.tag_id
            WHERE tg.taggable_type = 'Conversation' AND tg.context = 'labels' AND tg.taggable_id = c.id
          ) lbl ON TRUE
          LEFT JOIN LATERAL (
            SELECT so.conversation_id FROM omni.sales_orders so
            WHERE so.account_id = ci.account_id AND so.conversation_id = ci.conversation_id
              AND so.status IN ('confirmed', 'paid')
            LIMIT 1
          ) paid ON TRUE
          WHERE ci.account_id = ? AND c.created_at >= ? AND c.created_at < ?
        SQL
      end

      def append_optional_filters(clauses, binds, params)
        append_id_filter(clauses, binds, 'inbox_id', params[:channel_id])
        platforms = split_filter_values(params[:platform])
        if platforms.one?
          clauses << '(platform = ? OR source_platform = ?)'
          binds.push(platforms.first, platforms.first)
        elsif platforms.any?
          clauses << '(platform IN (?) OR source_platform IN (?))'
          binds.push(platforms, platforms)
        end
        append_text_filter(clauses, binds, 'status', params[:status])
        append_text_filter(clauses, binds, 'classification', params[:type])
        append_free_text_filter(clauses, binds, 'root_cause', params[:root_cause])
        append_text_filter(clauses, binds, 'lead_score', params[:lead_score])
      end
    end
  end
end
