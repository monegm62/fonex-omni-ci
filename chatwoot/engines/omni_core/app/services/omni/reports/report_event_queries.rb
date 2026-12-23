# frozen_string_literal: true

module Omni
  module Reports
    # Shared event/filter queries for the Live and Historical dashboards
    # (work order R7 B10): conversation filter clauses, the
    # conversation_events query builder with its workgroup/agent/platform/
    # channel/session/day-hour filters, event KPI counts, and the
    # per-agent missed/transferred/CSAT supplements for the Agent Score
    # Board. The including service provides @scope.
    module ReportEventQueries
      include FilterClauses
      include AgentCsat

      # The only event types the KPI counts read. Filtering by them lets the
      # (account_id, event_type, occurred_at) index skip the assigned/resolved
      # events, which are most of a day's events (load spec, CI run
      # 50332049286: 307 ms on 4,583 such events, ~0 with the filter).
      KPI_EVENT_TYPES = %w[handover_timeout transferred_agent transferred_workgroup manual_joined].freeze

      private

      # Returns [where_sql, binds, joins_sql] for conversation_events queries.
      def build_event_query(start_utc, end_utc, params, event_types: nil)
        clauses = ['e.account_id = ?', 'e.occurred_at >= ?', 'e.occurred_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        if event_types
          clauses << 'e.event_type IN (?)'
          binds << event_types
        end
        @scope.append_workgroup_scope(clauses, binds, WorkgroupSql::ID_SQL,
                                      requested_wg_id: params[:workgroup_id])
        append_id_filter(clauses, binds, 'e.actor_user_id', params[:agent_id])
        append_common_filters(clauses, binds, params, time_col: 'e.occurred_at', inbox_col: 'c.inbox_id',
                                                      platform_col: 'i.channel_type', display_col: 'c.display_id')
        [clauses.join(' AND '), binds, event_joins_sql]
      end

      def event_joins_sql
        <<~SQL
          INNER JOIN public.conversations c ON c.id = e.conversation_id AND c.account_id = e.account_id
          LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
          #{WorkgroupSql.joins_sql(account_sql: 'e.account_id', conversation_id_sql: 'e.conversation_id', team_id_sql: 'c.team_id')}
        SQL
      end

      def fetch_event_kpi_counts(start_utc, end_utc, params)
        where_sql, binds, joins = build_event_query(start_utc, end_utc, params, event_types: KPI_EVENT_TYPES)
        row = @scope.exec_query(<<~SQL, binds).first || {}
          SELECT
            COUNT(*) FILTER (WHERE e.event_type = 'handover_timeout') AS misses,
            COUNT(DISTINCT e.conversation_id) FILTER (WHERE e.event_type = 'handover_timeout') AS misses_impacted,
            COUNT(*) FILTER (WHERE e.event_type IN ('transferred_agent', 'transferred_workgroup')) AS transfers,
            COUNT(*) FILTER (WHERE e.event_type = 'manual_joined') AS manual_joined
          FROM omni.conversation_events e
          #{joins}
          WHERE #{where_sql}
        SQL
        { misses: row['misses'].to_i, misses_impacted: row['misses_impacted'].to_i,
          transfers: row['transfers'].to_i, manual_joined: row['manual_joined'].to_i }
      end

      # Per-agent Agent Score Board supplements: misses are handover
      # timeouts where the agent is the actor (the agent who missed),
      # transfers are transferred_agent events the agent performed.
      # Same event filters as the KPI counts.
      def fetch_agent_event_counts(start_utc, end_utc, params)
        where_sql, binds, joins = build_event_query(start_utc, end_utc, params,
                                                    event_types: %w[handover_timeout transferred_agent])
        rows = @scope.exec_query(<<~SQL, binds)
          SELECT e.actor_user_id, e.event_type, COUNT(*) AS cnt
          FROM omni.conversation_events e
          #{joins}
          WHERE #{where_sql} AND e.actor_user_id IS NOT NULL
          GROUP BY e.actor_user_id, e.event_type
        SQL
        rows.each_with_object({}) do |row, counts|
          entry = counts[row['actor_user_id'].to_i] ||= { missed_count: 0, transferred_count: 0 }
          entry[row['event_type'] == 'handover_timeout' ? :missed_count : :transferred_count] = row['cnt'].to_i
        end
      end

      # Average CSAT per agent, from the one scoped per-agent CSAT rule
      # (AgentCsat): workgroup scope and dashboard filters apply.
      def fetch_agent_csat_averages(start_utc, end_utc, params)
        agent_csat_stats(start_utc, end_utc, params).transform_values { |stat| stat[:avg_rating].to_f }
      end

      def merge_agent_score_extras(by_agent, event_counts, csat_averages)
        by_agent.map do |row|
          counts = event_counts[row[:id]] || {}
          row.merge(missed_count: counts[:missed_count].to_i,
                    transferred_count: counts[:transferred_count].to_i,
                    avg_csat: csat_averages[row[:id]])
        end
      end
    end
  end
end
