# frozen_string_literal: true

module Omni
  module Reports
    # Shared detail-row machinery for the Live and Historical dashboards
    # (work order R7 B10; extracted from LivePerformanceFilters so
    # Historical detail tables in B12 reuse the exact same row shape):
    # conversation rows from the ConversationMetrics base and event rows
    # from omni.conversation_events, both paginated, plus the event KPI
    # counts and the per-agent missed/transferred/CSAT supplements for
    # the Agent Score Board. The including service provides @scope and
    # build_base_query(start_utc, end_utc, params).
    module ReportDetailRows
      include OperationalWindow
      include ReportEventQueries
      include ReportRowSerializers

      private

      def fetch_conversation_rows(start_utc, end_utc, params, extra_where, page, per_page, total:)
        cte_sql, binds, wg_where, wg_binds = build_base_query(start_utc, end_utc, params)
        where_sql = [wg_where.presence, extra_where && "AND #{extra_where}"].compact.join(' ')
        where_sql = "WHERE #{extra_where}" if wg_where.empty? && extra_where
        rows = @scope.exec_query(<<~SQL, [*binds, *wg_binds, per_page, (page - 1) * per_page])
          #{cte_sql}
          SELECT
            b.conversation_id, b.display_id, ct.name AS contact_name, i.name AS channel_name,
            i.channel_type AS platform, wg.name AS workgroup_name, u.name AS agent_name, b.status,
            b.latest_queue_status, b.is_abandoned, b.first_response_sec, b.resolution_time_sec,
            b.handle_time_sec, b.created_at, b.latest_enqueued_at, b.latest_assigned_at,
            b.resolved_at, b.wait_sec, b.first_reply_created_at,
            #{operational_sql} AS wh_queued,
            #{detail_laterals_sql('b.account_id', 'b.conversation_id')}
          FROM base b
          LEFT JOIN public.contacts ct ON ct.id = b.contact_id AND ct.account_id = #{@scope.account.id.to_i}
          #{inboxes_join_sql}
          LEFT JOIN omni.workgroups wg ON wg.id = b.workgroup_id AND wg.account_id = #{@scope.account.id.to_i}
          LEFT JOIN public.users u ON u.id = b.assignee_id
          #{where_sql}
          ORDER BY b.created_at DESC, b.conversation_id DESC
          LIMIT ? OFFSET ?
        SQL
        [rows.map { |row| serialize_conv_row(row) }, total]
      end

      def fetch_event_rows(event_types, start_utc, end_utc, params, page, per_page)
        where_sql, binds, joins = build_event_query(start_utc, end_utc, params, event_types: event_types)
        rows = @scope.exec_query(<<~SQL, [*binds, per_page, (page - 1) * per_page])
          SELECT
            e.id, e.conversation_id, c.display_id, ct.name AS contact_name, i.name AS channel_name,
            i.channel_type AS platform,
            #{WorkgroupSql::NAME_SQL} AS workgroup_name, u.name AS actor_name,
            e.event_type, e.summary, e.occurred_at, COUNT(*) OVER () AS total_count,
            #{detail_laterals_sql('e.account_id', 'e.conversation_id')}
          FROM omni.conversation_events e
          #{joins}
          LEFT JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = c.account_id
          LEFT JOIN public.users u ON u.id = e.actor_user_id
          WHERE #{where_sql}
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT ? OFFSET ?
        SQL
        total = rows.first ? rows.first['total_count'].to_i : count_event_rows(where_sql, binds, joins)
        [rows.map { |row| serialize_event_row(row) }, total]
      end

      def count_event_rows(where_sql, binds, joins)
        @scope.exec_query(<<~SQL, binds).first['cnt'].to_i
          SELECT COUNT(*) AS cnt
          FROM omni.conversation_events e
          #{joins}
          WHERE #{where_sql}
        SQL
      end

      # Per-conversation detail cells, resolved with correlated subqueries
      # over the page rows only (indexed by account+conversation+type):
      # the assign/missed routing paths (actor names in event order),
      # assign/miss counts, total closed snooze time (snoozed -> unsnoozed
      # pairs; an open snooze is not counted yet) and the latest CSAT
      # rating. account_sql/conversation_sql are trusted column references
      # from the including query, never user input.
      def detail_laterals_sql(account_sql, conversation_sql)
        events = "FROM omni.conversation_events ev WHERE ev.account_id = #{account_sql} " \
                 "AND ev.conversation_id = #{conversation_sql}"
        path = lambda do |event_type|
          "(SELECT string_agg(u2.name, ' -> ' ORDER BY ev.occurred_at, ev.id) " \
            'FROM omni.conversation_events ev ' \
            'LEFT JOIN public.users u2 ON u2.id = ev.actor_user_id ' \
            "WHERE ev.account_id = #{account_sql} AND ev.conversation_id = #{conversation_sql} " \
            "AND ev.event_type = '#{event_type}')"
        end
        <<~SQL.chomp
          #{path.call('assigned')} AS routing_path_agents,
          (SELECT COUNT(*) #{events} AND ev.event_type = 'assigned') AS assign_count,
          #{path.call('handover_timeout')} AS missed_routing_path_agents,
          (SELECT COUNT(*) #{events} AND ev.event_type = 'handover_timeout') AS misses_count,
          (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (s.occurred_at - s.prev_at))), 0)
             FROM (SELECT ev.event_type, ev.occurred_at,
                          LAG(ev.event_type) OVER w AS prev_type,
                          LAG(ev.occurred_at) OVER w AS prev_at
                     #{events} AND ev.event_type IN ('snoozed', 'unsnoozed')
                     WINDOW w AS (ORDER BY ev.occurred_at, ev.id)) s
            WHERE s.event_type = 'unsnoozed' AND s.prev_type = 'snoozed') AS snooze_sec,
          (SELECT r.rating FROM public.csat_survey_responses r
            WHERE r.account_id = #{account_sql} AND r.conversation_id = #{conversation_sql}
            ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS csat_score
        SQL
      end
    end
  end
end
