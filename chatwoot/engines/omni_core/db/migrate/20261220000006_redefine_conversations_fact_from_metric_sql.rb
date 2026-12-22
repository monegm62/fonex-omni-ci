# frozen_string_literal: true

# Rebuilds the analytics.conversations_fact view (kept for a future BI tool,
# decision A18) with the same metric rules the report services run
# (Omni::Reports::ConversationMetrics, work order R7 A4).
#
# Work order R8 B12: the view SQL is frozen here as plain text. It used to
# be built from the live METRIC_SQL constant, so a later change of the
# constant changed what this old migration creates (and could break it on
# a fresh database). A change of METRIC_SQL now needs a NEW migration with
# its own frozen text; fact_view_sql_spec.rb fails until it exists.
class RedefineConversationsFactFromMetricSql < ActiveRecord::Migration[7.0]
  FROZEN_SELECT_SQL = <<~SQL
    WITH convs AS (
      SELECT c.id, c.account_id, c.display_id, c.inbox_id, c.assignee_id, c.contact_id,
             c.team_id, c.status, c.created_at, c.status_changed_at,
             c.first_reply_created_at, c.last_activity_at
      FROM public.conversations c
    ),
    latest_qe AS (
      SELECT DISTINCT ON (q.conversation_id) q.conversation_id, q.id, q.workgroup_id,
             q.status, q.assigned_at, q.abandoned_at, q.completed_at, q.enqueued_at, q.handover_count
      FROM omni.queue_entries q
      INNER JOIN convs c ON c.id = q.conversation_id
      WHERE q.account_id = c.account_id AND q.enqueued_at >= '-infinity'::timestamp
      ORDER BY q.conversation_id, q.enqueued_at DESC, q.id DESC
    ),
    frt AS (
      SELECT DISTINCT ON (re.conversation_id) re.conversation_id, re.value
      FROM public.reporting_events re
      INNER JOIN convs c ON c.id = re.conversation_id
      WHERE re.account_id = c.account_id AND re.name = 'first_response' AND re.created_at >= '-infinity'::timestamp
      ORDER BY re.conversation_id, re.created_at ASC, re.id ASC
    ),
    res AS (
      SELECT DISTINCT ON (re.conversation_id) re.conversation_id, re.value
      FROM public.reporting_events re
      INNER JOIN convs c ON c.id = re.conversation_id
      WHERE re.account_id = c.account_id AND re.name = 'conversation_resolved' AND re.created_at >= '-infinity'::timestamp
      ORDER BY re.conversation_id, re.created_at DESC, re.id DESC
    ),
    ev_resolved AS (
      SELECT DISTINCT ON (ev.conversation_id) ev.conversation_id, ev.occurred_at
      FROM omni.conversation_events ev
      INNER JOIN convs c ON c.id = ev.conversation_id
      WHERE ev.account_id = c.account_id AND ev.event_type = 'resolved' AND ev.occurred_at >= '-infinity'::timestamp
      ORDER BY ev.conversation_id, ev.occurred_at DESC, ev.id DESC
    ),
    ev_assigned AS (
      SELECT DISTINCT ON (ev.conversation_id) ev.conversation_id, ev.occurred_at
      FROM omni.conversation_events ev
      INNER JOIN convs c ON c.id = ev.conversation_id
      LEFT JOIN ev_resolved er ON er.conversation_id = ev.conversation_id
      WHERE ev.account_id = c.account_id AND ev.occurred_at >= '-infinity'::timestamp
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
        ON wg_team.account_id = c.account_id AND wg_team.chatwoot_team_id = c.team_id
      CROSS JOIN LATERAL (SELECT COALESCE(er.occurred_at,
        CASE WHEN c.status = 1 THEN c.status_changed_at END) AS resolved_at) r
    )
    SELECT
      base.account_id,
      base.conversation_id,
      base.display_id,
      base.inbox_id,
      i.name AS channel_name,
      i.channel_type AS platform,
      base.workgroup_id,
      COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
      base.assignee_id,
      u.name AS agent_name,
      base.contact_id,
      ct.name AS contact_name,
      base.status,
      base.created_at,
      base.first_reply_created_at,
      base.status_changed_at,
      base.last_activity_at,
      base.latest_queue_entry_id,
      base.latest_queue_status,
      base.latest_enqueued_at,
      base.latest_assigned_at,
      base.latest_abandoned_at,
      base.latest_handover_count,
      base.is_routed,
      base.is_abandoned,
      base.is_handled_by_agent,
      base.first_response_sec,
      base.resolution_time_sec,
      base.handle_time_sec
    FROM base
    LEFT JOIN public.inboxes i ON i.id = base.inbox_id AND i.account_id = base.account_id
    LEFT JOIN public.users u ON u.id = base.assignee_id
    LEFT JOIN public.contacts ct ON ct.id = base.contact_id AND ct.account_id = base.account_id
    LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = base.workgroup_id AND wg_qe.account_id = base.account_id
    LEFT JOIN omni.workgroups wg_team
      ON wg_team.account_id = base.account_id AND wg_team.chatwoot_team_id = base.team_id
  SQL

  def up
    execute "CREATE OR REPLACE VIEW analytics.conversations_fact AS\n#{FROZEN_SELECT_SQL}"
  end

  # Restores the view definition from 20261220000004_create_analytics_views.
  def down
    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.conversations_fact AS
      SELECT
        c.account_id,
        c.id AS conversation_id,
        c.display_id,
        c.inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
        COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
        c.assignee_id,
        u.name AS agent_name,
        c.contact_id,
        ct.name AS contact_name,
        c.status,
        c.created_at,
        c.first_reply_created_at,
        c.status_changed_at,
        c.last_activity_at,
        qe.id AS latest_queue_entry_id,
        qe.status AS latest_queue_status,
        qe.enqueued_at AS latest_enqueued_at,
        qe.assigned_at AS latest_assigned_at,
        qe.abandoned_at AS latest_abandoned_at,
        qe.handover_count AS latest_handover_count,
        (qe.id IS NOT NULL) AS is_routed,
        (
          qe.status = 'abandoned'
          OR (qe.status = 'completed' AND qe.assigned_at IS NULL)
        ) AS is_abandoned,
        (c.assignee_id IS NOT NULL) AS is_handled_by_agent,
        frt.value AS first_response_sec,
        res.value AS resolution_time_sec,
        aht.handle_time_sec AS handle_time_sec
      FROM public.conversations c
      LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
      LEFT JOIN public.users u ON u.id = c.assignee_id
      LEFT JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = c.account_id
      LEFT JOIN LATERAL (
        SELECT q.*
        FROM omni.queue_entries q
        WHERE q.account_id = c.account_id AND q.conversation_id = c.id
        ORDER BY q.enqueued_at DESC, q.id DESC
        LIMIT 1
      ) qe ON TRUE
      LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = c.account_id
      LEFT JOIN omni.workgroups wg_team
        ON wg_team.account_id = c.account_id AND wg_team.chatwoot_team_id = c.team_id
      LEFT JOIN LATERAL (
        SELECT re.value
        FROM public.reporting_events re
        WHERE re.account_id = c.account_id
          AND re.conversation_id = c.id
          AND re.name = 'first_response'
        ORDER BY re.created_at ASC, re.id ASC
        LIMIT 1
      ) frt ON TRUE
      LEFT JOIN LATERAL (
        SELECT re.value
        FROM public.reporting_events re
        WHERE re.account_id = c.account_id
          AND re.conversation_id = c.id
          AND re.name = 'conversation_resolved'
        ORDER BY re.created_at DESC, re.id DESC
        LIMIT 1
      ) res ON TRUE
      LEFT JOIN LATERAL (
        SELECT
          CASE
            WHEN res_ev.resolved_at IS NOT NULL AND COALESCE(asg_ev.assigned_at, qe.assigned_at) IS NOT NULL
              AND res_ev.resolved_at >= COALESCE(asg_ev.assigned_at, qe.assigned_at)
            THEN EXTRACT(EPOCH FROM (res_ev.resolved_at - COALESCE(asg_ev.assigned_at, qe.assigned_at)))::double precision
            ELSE NULL
          END AS handle_time_sec
        FROM (
          SELECT COALESCE(
            (SELECT ev.occurred_at FROM omni.conversation_events ev
             WHERE ev.account_id = c.account_id AND ev.conversation_id = c.id AND ev.event_type = 'resolved'
             ORDER BY ev.occurred_at DESC, ev.id DESC LIMIT 1),
            CASE WHEN c.status = 1 THEN c.status_changed_at ELSE NULL END
          ) AS resolved_at
        ) res_ev
        LEFT JOIN LATERAL (
          SELECT ev.occurred_at AS assigned_at
          FROM omni.conversation_events ev
          WHERE ev.account_id = c.account_id
            AND ev.conversation_id = c.id
            AND ev.event_type IN ('assigned', 'manual_joined', 'transferred_agent')
            AND (res_ev.resolved_at IS NULL OR ev.occurred_at <= res_ev.resolved_at)
          ORDER BY ev.occurred_at DESC, ev.id DESC
          LIMIT 1
        ) asg_ev ON TRUE
      ) aht ON TRUE;
    SQL
  end
end
