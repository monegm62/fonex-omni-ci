# frozen_string_literal: true

module Omni
  module Reports
    # The ONE workgroup rule for queries outside the ConversationMetrics base
    # CTE (work order R8 B11). It must stay identical to the rule inside
    # METRIC_SQL: latest queue entry, else the team workgroup.
    module WorkgroupSql
      module_function

      # A conversation belongs to the workgroup of its latest queue entry,
      # else to the workgroup of its team. Callers pass their own column
      # references and read the two expressions below.
      ID_SQL = 'COALESCE(qe.workgroup_id, wg_team.id)'
      NAME_SQL = 'COALESCE(wg_qe.name, wg_team.name)'

      def joins_sql(account_sql:, conversation_id_sql:, team_id_sql:)
        <<~SQL.squish
          LEFT JOIN LATERAL (
            SELECT q.workgroup_id FROM omni.queue_entries q
            WHERE q.account_id = #{account_sql} AND q.conversation_id = #{conversation_id_sql}
            ORDER BY q.enqueued_at DESC, q.id DESC LIMIT 1
          ) qe ON TRUE
          LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = #{account_sql}
          LEFT JOIN omni.workgroups wg_team
            ON wg_team.account_id = #{account_sql} AND wg_team.chatwoot_team_id = #{team_id_sql}
        SQL
      end
    end
  end
end
