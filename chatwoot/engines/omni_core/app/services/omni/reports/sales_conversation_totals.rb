# frozen_string_literal: true

module Omni
  module Reports
    # Every scoped conversation created in the window: the denominator of the
    # Sales Insights conversion rate (work order R8 G5) and the Labels total.
    # One query for both (ponytail review); it never builds the metrics base.
    module SalesConversationTotals
      private

      # Total Conversations is every scoped conversation created in the
      # window, not only the ones with a sale signal. It only needs each
      # conversation's workgroup, so it joins the workgroup rule directly
      # (and only when a workgroup scope applies) and never builds the
      # metrics base.
      def count_scoped_conversations(start_utc, end_utc, params)
        clauses = ['c.account_id = ?', 'c.created_at >= ?', 'c.created_at < ?']
        binds = [@scope.account.id, start_utc, end_utc]
        conv_clauses, conv_binds = build_conv_clauses(params)
        clauses.concat(conv_clauses)
        binds.concat(conv_binds)
        workgroup_joins = scoped_workgroup_joins(clauses, binds, params)
        sql = <<~SQL.squish
          SELECT COUNT(*) AS cnt FROM public.conversations c
          LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
          #{workgroup_joins}
          WHERE #{clauses.join(' AND ')}
        SQL
        @scope.exec_query(sql, binds).first['cnt'].to_i
      end

      def scoped_workgroup_joins(clauses, binds, params)
        return '' unless @scope.restricted? || params[:workgroup_id].present?

        @scope.append_workgroup_scope(clauses, binds, WorkgroupSql::ID_SQL, requested_wg_id: params[:workgroup_id])
        WorkgroupSql.joins_sql(account_sql: 'c.account_id', conversation_id_sql: 'c.id', team_id_sql: 'c.team_id')
      end
    end
  end
end
