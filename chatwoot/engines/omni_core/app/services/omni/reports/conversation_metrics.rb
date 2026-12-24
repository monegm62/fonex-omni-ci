# frozen_string_literal: true

module Omni
  module Reports
    # Builds one CTE query that resolves the per-conversation report metrics
    # (latest queue entry, first-response / resolution reporting events and
    # handle time from conversation events) for the conversations created in
    # a window.
    #
    # This replaces scanning the analytics fact view, whose LATERAL
    # sub-queries run once per conversation per query: the Phase 6 load spec
    # (round 6) measured Historical Performance at 3.3s on the CI runner
    # because five fact scans each re-ran four laterals over ~53k rows.
    # Here each metric is resolved once with DISTINCT ON over the window's
    # conversations, joined back as a set, so one pass serves every
    # aggregate the caller groups out of it.
    module ConversationMetrics
      module_function

      # Single source of truth for conversation metrics. Change here only.
      # The analytics fact view is generated from this same
      # SQL by migration 20261220000006 (work order R7 A4): the tokens
      # __ACCOUNT_ID__ / __WINDOW_START__ become binds here and column
      # references / -infinity in the view. The CTEs expect a preceding
      # `convs` CTE with the conversation columns selected in base_cte.
      METRIC_SQL = <<~SQL
        latest_qe AS (
          SELECT DISTINCT ON (q.conversation_id) q.conversation_id, q.id, q.workgroup_id,
                 q.status, q.assigned_at, q.abandoned_at, q.completed_at, q.enqueued_at, q.handover_count
          FROM omni.queue_entries q
          INNER JOIN convs c ON c.id = q.conversation_id
          WHERE q.account_id = __ACCOUNT_ID__ AND q.enqueued_at >= __WINDOW_START__
          ORDER BY q.conversation_id, q.enqueued_at DESC, q.id DESC
        ),
        frt AS (
          SELECT DISTINCT ON (re.conversation_id) re.conversation_id, re.value
          FROM public.reporting_events re
          INNER JOIN convs c ON c.id = re.conversation_id
          WHERE re.account_id = __ACCOUNT_ID__ AND re.name = 'first_response' AND re.created_at >= __WINDOW_START__
          ORDER BY re.conversation_id, re.created_at ASC, re.id ASC
        ),
        res AS (
          SELECT DISTINCT ON (re.conversation_id) re.conversation_id, re.value
          FROM public.reporting_events re
          INNER JOIN convs c ON c.id = re.conversation_id
          WHERE re.account_id = __ACCOUNT_ID__ AND re.name = 'conversation_resolved' AND re.created_at >= __WINDOW_START__
          ORDER BY re.conversation_id, re.created_at DESC, re.id DESC
        ),
        ev_resolved AS (
          SELECT DISTINCT ON (ev.conversation_id) ev.conversation_id, ev.occurred_at
          FROM omni.conversation_events ev
          INNER JOIN convs c ON c.id = ev.conversation_id
          WHERE ev.account_id = __ACCOUNT_ID__ AND ev.event_type = 'resolved' AND ev.occurred_at >= __WINDOW_START__
          ORDER BY ev.conversation_id, ev.occurred_at DESC, ev.id DESC
        ),
        ev_assigned AS (
          SELECT DISTINCT ON (ev.conversation_id) ev.conversation_id, ev.occurred_at
          FROM omni.conversation_events ev
          INNER JOIN convs c ON c.id = ev.conversation_id
          LEFT JOIN ev_resolved er ON er.conversation_id = ev.conversation_id
          WHERE ev.account_id = __ACCOUNT_ID__ AND ev.occurred_at >= __WINDOW_START__
            AND ev.event_type IN ('assigned', 'manual_joined', 'transferred_agent')
            AND (COALESCE(er.occurred_at, CASE WHEN c.status = 1 THEN c.status_changed_at END) IS NULL
                 OR ev.occurred_at <= COALESCE(er.occurred_at,
                                                CASE WHEN c.status = 1 THEN c.status_changed_at END))
          ORDER BY ev.conversation_id, ev.occurred_at DESC, ev.id DESC
        ),
        base AS (
          SELECT
            c.account_id, c.id AS conversation_id, c.display_id, c.inbox_id, c.assignee_id,
            c.contact_id, c.team_id, c.status, c.created_at, c.first_reply_created_at,
            c.status_changed_at, c.last_activity_at,
            COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
            qe.id AS latest_queue_entry_id,
            qe.status AS latest_queue_status,
            qe.enqueued_at AS latest_enqueued_at, qe.assigned_at AS latest_assigned_at,
            qe.abandoned_at AS latest_abandoned_at, qe.completed_at AS latest_completed_at,
            qe.handover_count AS latest_handover_count,
            (qe.conversation_id IS NOT NULL) AS is_routed,
            (qe.status = 'abandoned' OR (qe.status = 'completed' AND qe.assigned_at IS NULL)) AS is_abandoned,
            (c.assignee_id IS NOT NULL) AS is_handled_by_agent,
            r.resolved_at,
            -- Latest-entry queue wait (R7 B5): enqueue to assignment /
            -- abandonment / completion, or to now; NULL when never queued.
            CASE WHEN qe.conversation_id IS NOT NULL
                 THEN EXTRACT(EPOCH FROM (COALESCE(qe.assigned_at, qe.abandoned_at,
                      qe.completed_at, NOW()) - qe.enqueued_at))::double precision
            END AS wait_sec,
            frt.value AS first_response_sec,
            res.value AS resolution_time_sec,
            CASE WHEN resolved_at IS NOT NULL AND COALESCE(ea.occurred_at, qe.assigned_at) IS NOT NULL
                      AND resolved_at >= COALESCE(ea.occurred_at, qe.assigned_at)
                 THEN EXTRACT(EPOCH FROM (resolved_at - COALESCE(ea.occurred_at, qe.assigned_at)))::double precision
            END AS handle_time_sec
          FROM convs c
          LEFT JOIN latest_qe qe ON qe.conversation_id = c.id
          LEFT JOIN frt ON frt.conversation_id = c.id
          LEFT JOIN res ON res.conversation_id = c.id
          LEFT JOIN ev_resolved er ON er.conversation_id = c.id
          LEFT JOIN ev_assigned ea ON ea.conversation_id = c.id
          LEFT JOIN omni.workgroups wg_team
            ON wg_team.account_id = __ACCOUNT_ID__ AND wg_team.chatwoot_team_id = c.team_id
          CROSS JOIN LATERAL (SELECT COALESCE(er.occurred_at,
            CASE WHEN c.status = 1 THEN c.status_changed_at END) AS resolved_at) r
        )
      SQL

      # The workgroup rule for queries outside the base CTE lives in WorkgroupSql.
      # Returns [cte_sql, binds]. The final CTE is `base` with one row per
      # conversation in the window. `conv_clauses`/`conv_binds` add extra
      # predicates on the conversations table (alias `c`, e.g. assignee,
      # inbox, platform via the inboxes join, display_id, day hour).
      #
      # Reports call base_cte: stored rows plus the dirty conversations computed
      # live (StoredMetrics). live_base_cte computes every conversation; the
      # refresher and the parity specs use it.
      def base_cte(**) = StoredMetrics.base_cte(**)

      def live_base_cte(account_id:, start_utc:, end_utc:, conv_clauses: [], conv_binds: [])
        clauses = ['c.account_id = ?', 'c.created_at >= ?', 'c.created_at < ?', *conv_clauses]
        binds = [account_id, start_utc, end_utc, *conv_binds]
        # Per metric CTE, in order of appearance: account and the window
        # start. Queue entries and metric events are written after their
        # conversation is created, so none can precede the window start
        # for conversations created inside it; the lower bound lets the
        # planner range-scan instead of reading the whole event history.
        # Limitation (work order R7 A6): backfilled/imported events dated
        # earlier than the conversation itself are ignored by this bound,
        # so such a conversation can report as unrouted with no FRT/AHT
        # here while the unbounded fact view still sees those events.
        binds += ([account_id, start_utc] * 5) + [account_id]
        convs_sql = <<~SQL
          WITH convs AS MATERIALIZED (
            SELECT c.id, c.account_id, c.display_id, c.inbox_id, c.assignee_id, c.contact_id,
                   c.team_id, c.status, c.created_at, c.status_changed_at,
                   c.first_reply_created_at, c.last_activity_at
            FROM public.conversations c
            LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
            WHERE #{clauses.join(' AND ')}
          )
        SQL
        metric_sql = METRIC_SQL.gsub('__ACCOUNT_ID__', '?').gsub('__WINDOW_START__', '?')
        ["#{convs_sql},\n#{metric_sql}", binds]
      end
    end
  end
end
