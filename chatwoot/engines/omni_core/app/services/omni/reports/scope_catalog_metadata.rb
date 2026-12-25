# frozen_string_literal: true

module Omni
  module Reports
    # Catalog option values that need their own scoped queries
    # (dissatisfaction reasons, sales metadata), extracted from
    # ScopeContext to keep it under the class-length limit.
    module ScopeCatalogMetadata
      # Option lists only offer values seen in the last 13 months (work order
      # R8 B10): bounded so they never scan the whole history, wide enough to
      # filter a year-over-year comparison.
      OPTIONS_SINCE_SQL = "(NOW() - INTERVAL '400 days')"
      INSIGHT_COLUMNS = { 'type' => 'classification', 'root_cause' => 'root_cause',
                          'lead_score' => 'lead_score::text' }.freeze

      private

      # Distinct reason texts left on dissatisfied CSAT responses
      # (rating < 4), scoped to the supervisor's workgroups when restricted.
      def dissatisfaction_reasons
        return [] if restricted? && @restricted_workgroup_ids.empty?

        clauses = ['account_id = ?', "created_at >= #{OPTIONS_SINCE_SQL}", 'rating < 4',
                   "feedback_message IS NOT NULL AND btrim(feedback_message) <> ''"]
        binds = [@account.id]
        if restricted?
          clauses << 'workgroup_id IN (?)'
          binds << @restricted_workgroup_ids
        end
        sql = 'SELECT DISTINCT feedback_message AS value FROM analytics.csat_fact ' \
              "WHERE #{clauses.join(' AND ')} ORDER BY 1 LIMIT 100"
        exec_query(sql, binds).pluck('value')
      end

      # Distinct values of one sales-insight field (Type / Root Cause /
      # Lead Score, work order R7 B1/B7) UNIONed across both dashboard
      # sources: the ingested order metadata key and the matching
      # omni.conversation_insights column.
      def sales_metadata_values(key)
        return [] if restricted? && @restricted_workgroup_ids.empty?

        column = INSIGHT_COLUMNS.fetch(key)
        sql = "SELECT DISTINCT value FROM (#{order_values_sql} UNION ALL #{insight_values_sql(column)}) v " \
              'WHERE NULLIF(btrim(value), \'\') IS NOT NULL ORDER BY 1 LIMIT 100'
        exec_query(sql, sales_values_binds(key)).pluck('value')
      end

      def order_values_sql
        join = restricted? ? 'INNER JOIN analytics.sales_fact sf ON sf.order_id = o.id AND sf.account_id = o.account_id' : ''
        scope = restricted? ? ' AND sf.workgroup_id IN (?)' : ''
        "SELECT o.metadata->>? AS value FROM omni.sales_orders o #{join} " \
          "WHERE o.account_id = ? AND o.ordered_at >= #{OPTIONS_SINCE_SQL}#{scope}"
      end

      # The conversation and workgroup joins are needed only to scope a
      # restricted supervisor; everyone else reads the insights table alone.
      def insight_values_sql(column)
        select = "SELECT ci.#{column} AS value FROM omni.conversation_insights ci"
        where = "WHERE ci.account_id = ? AND ci.created_at >= #{OPTIONS_SINCE_SQL}"
        return "#{select} #{where}" unless restricted?

        joins = WorkgroupSql.joins_sql(account_sql: 'ci.account_id', conversation_id_sql: 'ci.conversation_id',
                                       team_id_sql: 'c.team_id')
        "#{select} INNER JOIN public.conversations c ON c.id = ci.conversation_id AND c.account_id = ci.account_id " \
          "#{joins} #{where} AND #{WorkgroupSql::ID_SQL} IN (?)"
      end

      def sales_values_binds(key)
        binds = [key, @account.id]
        binds << @restricted_workgroup_ids if restricted?
        binds << @account.id
        binds << @restricted_workgroup_ids if restricted?
        binds
      end
    end
  end
end
