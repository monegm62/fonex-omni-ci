# frozen_string_literal: true

module Omni
  module Reports
    # The ONE per-agent CSAT rule (work order R8 B1/B11): survey responses
    # received in the window, from the same scoped source as the CSAT
    # dashboard (analytics.csat_fact), with the workgroup scope and the
    # dashboard filters applied. Used by the Agent Score Board and by
    # Agents Performance. The including service provides @scope and
    # FilterClauses.
    module AgentCsat
      private

      # Returns { user_id => { responses:, avg_rating: } }.
      def agent_csat_stats(start_utc, end_utc, params, agent_ids: nil)
        clauses = ['cs.account_id = ?', 'cs.created_at >= ?', 'cs.created_at < ?', 'cs.assigned_agent_id IS NOT NULL']
        binds = [@scope.account.id, start_utc, end_utc]
        @scope.append_workgroup_scope(clauses, binds, 'cs.workgroup_id', requested_wg_id: params[:workgroup_id])
        append_agent_csat_filters(clauses, binds, params, agent_ids)
        rows = @scope.exec_query(<<~SQL.squish, binds)
          SELECT cs.assigned_agent_id, COUNT(*) AS responses, ROUND(AVG(cs.rating)::numeric, 2) AS avg_rating
          FROM analytics.csat_fact cs
          WHERE #{clauses.join(' AND ')}
          GROUP BY cs.assigned_agent_id
        SQL
        rows.each_with_object({}) do |row, stats|
          stats[row['assigned_agent_id'].to_i] = { responses: row['responses'].to_i, avg_rating: row['avg_rating']&.to_f }
        end
      end

      def append_agent_csat_filters(clauses, binds, params, agent_ids)
        if agent_ids
          clauses << 'cs.assigned_agent_id IN (?)'
          binds << agent_ids
        else
          append_id_filter(clauses, binds, 'cs.assigned_agent_id', params[:agent_id])
        end
        append_text_filter(clauses, binds, 'cs.platform', params[:platform])
        append_id_filter(clauses, binds, 'cs.inbox_id', params[:channel_id])
        append_id_filter(clauses, binds, 'cs.display_id', params[:session_id])
      end
    end
  end
end
