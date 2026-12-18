# frozen_string_literal: true

module Omni
  module Reports
    # Counts the CSAT survey messages sent in a window: the denominator of
    # the response rate. Split out of CsatService in work order R8.
    class CsatSurveysSent
      include FilterClauses

      INPUT_CSAT_CONTENT_TYPE = 9
      SCOPING_PARAMS = %i[workgroup_id agent_id platform session_id].freeze

      def initialize(scope:)
        @scope = scope
      end

      def count(start_utc, end_utc, params)
        clauses = ['m.account_id = ?', 'm.content_type = ?', 'm.created_at >= ?', 'm.created_at < ?']
        binds = [@scope.account.id, INPUT_CSAT_CONTENT_TYPE, start_utc, end_utc]
        append_id_filter(clauses, binds, 'm.inbox_id', params[:channel_id])
        sql, sql_binds = scoped?(params) ? scoped_sql(clauses, binds, params) : plain_sql(clauses, binds)
        @scope.exec_query(sql, sql_binds).first['cnt'].to_i
      end

      private

      def scoped?(params)
        @scope.restricted? || SCOPING_PARAMS.any? { |key| params[key].present? }
      end

      def plain_sql(clauses, binds)
        ["SELECT COUNT(*) AS cnt FROM public.messages m WHERE #{clauses.join(' AND ')}", binds]
      end

      # Scoping needs only the conversation's workgroup, assignee and display
      # id, so the survey messages join their conversations and the workgroup
      # rule directly; the metrics base is never built (work order R8 B9).
      def scoped_sql(clauses, binds, params)
        scope_clauses = []
        scope_binds = []
        @scope.append_workgroup_scope(scope_clauses, scope_binds, WorkgroupSql::ID_SQL, requested_wg_id: params[:workgroup_id])
        agent_id = params[:agent_id]
        @scope.append_agent_scope(scope_clauses, scope_binds, 'c.assignee_id', requested_agent_id: agent_id) if agent_id.present?
        append_id_filter(scope_clauses, scope_binds, 'c.display_id', params[:session_id])
        append_text_filter(scope_clauses, scope_binds, 'i.channel_type', params[:platform])
        sql = <<~SQL.squish
          SELECT COUNT(*) AS cnt
          FROM public.messages m
          INNER JOIN public.conversations c ON c.id = m.conversation_id AND c.account_id = m.account_id
          LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
          #{WorkgroupSql.joins_sql(account_sql: 'c.account_id', conversation_id_sql: 'c.id', team_id_sql: 'c.team_id')}
          WHERE #{(clauses + scope_clauses).join(' AND ')}
        SQL
        [sql, [*binds, *scope_binds]]
      end
    end
  end
end
