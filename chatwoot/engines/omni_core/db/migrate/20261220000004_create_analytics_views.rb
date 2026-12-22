# frozen_string_literal: true

class CreateAnalyticsViews < ActiveRecord::Migration[7.0]
  def up
    execute 'CREATE SCHEMA IF NOT EXISTS analytics;'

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

    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.queue_fact AS
      SELECT
        q.account_id,
        q.id AS queue_entry_id,
        q.conversation_id,
        c.display_id,
        q.workgroup_id,
        wg.name AS workgroup_name,
        c.inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        q.assigned_user_id,
        u.name AS assigned_agent_name,
        q.status,
        q.priority,
        q.handover_count,
        q.enqueued_at,
        q.assigned_at,
        q.completed_at,
        q.abandoned_at,
        (
          q.status = 'abandoned'
          OR (q.status = 'completed' AND q.assigned_at IS NULL)
        ) AS is_abandoned,
        EXTRACT(
          EPOCH FROM (COALESCE(q.assigned_at, q.abandoned_at, q.completed_at, NOW()) - q.enqueued_at)
        )::double precision AS wait_time_sec
      FROM omni.queue_entries q
      INNER JOIN public.conversations c ON c.id = q.conversation_id AND c.account_id = q.account_id
      LEFT JOIN omni.workgroups wg ON wg.id = q.workgroup_id AND wg.account_id = q.account_id
      LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = q.account_id
      LEFT JOIN public.users u ON u.id = q.assigned_user_id;
    SQL

    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.agent_state_fact AS
      SELECT
        l.account_id,
        l.id AS state_log_id,
        l.user_id,
        u.name AS agent_name,
        u.email AS agent_email,
        l.previous_state,
        l.state,
        l.not_ready_reason_id,
        COALESCE(l.reason_name_snapshot, r.name) AS reason_name,
        l.source,
        l.started_at,
        l.ended_at,
        COALESCE(
          l.duration_sec,
          GREATEST(0, EXTRACT(EPOCH FROM (NOW() - l.started_at))::integer)
        ) AS effective_duration_sec
      FROM omni.agent_state_logs l
      INNER JOIN public.users u ON u.id = l.user_id
      LEFT JOIN omni.not_ready_reasons r ON r.id = l.not_ready_reason_id AND r.account_id = l.account_id;
    SQL

    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.csat_fact AS
      SELECT
        r.account_id,
        r.id AS csat_response_id,
        r.conversation_id,
        c.display_id,
        c.inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
        COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
        r.contact_id,
        ct.name AS contact_name,
        r.assigned_agent_id,
        u.name AS agent_name,
        r.rating,
        (r.rating >= 4) AS is_satisfied,
        r.feedback_message,
        r.created_at
      FROM public.csat_survey_responses r
      INNER JOIN public.conversations c ON c.id = r.conversation_id AND c.account_id = r.account_id
      LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = r.account_id
      LEFT JOIN public.contacts ct ON ct.id = r.contact_id AND ct.account_id = r.account_id
      LEFT JOIN public.users u ON u.id = r.assigned_agent_id
      LEFT JOIN LATERAL (
        SELECT q.workgroup_id
        FROM omni.queue_entries q
        WHERE q.account_id = r.account_id AND q.conversation_id = r.conversation_id
        ORDER BY q.enqueued_at DESC, q.id DESC
        LIMIT 1
      ) qe ON TRUE
      LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = r.account_id
      LEFT JOIN omni.workgroups wg_team
        ON wg_team.account_id = r.account_id AND wg_team.chatwoot_team_id = c.team_id;
    SQL

    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.messages_fts AS
      SELECT
        m.account_id,
        m.id AS message_id,
        m.conversation_id,
        c.display_id,
        m.inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
        COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
        c.contact_id,
        ct.name AS contact_name,
        c.assignee_id,
        u.name AS agent_name,
        m.message_type,
        m.private,
        m.content,
        analytics.normalize_arabic_text(coalesce(m.content, '')) AS normalized_content,
        m.created_at
      FROM public.messages m
      INNER JOIN public.conversations c ON c.id = m.conversation_id AND c.account_id = m.account_id
      LEFT JOIN public.inboxes i ON i.id = m.inbox_id AND i.account_id = m.account_id
      LEFT JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = m.account_id
      LEFT JOIN public.users u ON u.id = c.assignee_id
      LEFT JOIN LATERAL (
        SELECT q.workgroup_id
        FROM omni.queue_entries q
        WHERE q.account_id = m.account_id AND q.conversation_id = m.conversation_id
        ORDER BY q.enqueued_at DESC, q.id DESC
        LIMIT 1
      ) qe ON TRUE
      LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = m.account_id
      LEFT JOIN omni.workgroups wg_team
        ON wg_team.account_id = m.account_id AND wg_team.chatwoot_team_id = c.team_id
      WHERE m.content IS NOT NULL AND m.content <> '' AND m.message_type IN (0, 1);
    SQL

    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.labels_fact AS
      SELECT
        c.account_id,
        tg.id AS tagging_id,
        c.id AS conversation_id,
        c.display_id,
        c.inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
        COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
        c.assignee_id,
        c.status AS conversation_status,
        c.created_at AS conversation_created_at,
        t.name AS label_slug,
        COALESCE(l.title, t.name) AS label_title,
        COALESCE(l.color, '#0C646E') AS label_color,
        tg.created_at AS tagged_at
      FROM public.taggings tg
      INNER JOIN public.tags t ON t.id = tg.tag_id
      INNER JOIN public.conversations c ON c.id = tg.taggable_id
      LEFT JOIN public.labels l ON l.account_id = c.account_id AND l.title = t.name
      LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
      LEFT JOIN LATERAL (
        SELECT q.workgroup_id
        FROM omni.queue_entries q
        WHERE q.account_id = c.account_id AND q.conversation_id = c.id
        ORDER BY q.enqueued_at DESC, q.id DESC
        LIMIT 1
      ) qe ON TRUE
      LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = c.account_id
      LEFT JOIN omni.workgroups wg_team
        ON wg_team.account_id = c.account_id AND wg_team.chatwoot_team_id = c.team_id
      WHERE tg.taggable_type = 'Conversation' AND tg.context = 'labels';
    SQL

    # Strict tenant isolation on every join in sales_fact (🔴 2).
    execute <<~SQL
      CREATE OR REPLACE VIEW analytics.sales_fact AS
      SELECT
        o.account_id,
        o.id AS order_id,
        o.external_order_id,
        o.source_platform,
        o.status,
        o.currency,
        o.amount_cents,
        o.campaign_ref,
        o.ordered_at,
        o.conversation_id,
        c.display_id,
        COALESCE(o.inbox_id, c.inbox_id) AS inbox_id,
        i.name AS channel_name,
        i.channel_type AS platform,
        COALESCE(qe.workgroup_id, wg_team.id) AS workgroup_id,
        COALESCE(wg_qe.name, wg_team.name) AS workgroup_name,
        wm.user_id AS agent_id,
        u.name AS agent_name,
        COALESCE(o.contact_id, c.contact_id) AS contact_id,
        ct.name AS contact_name,
        COALESCE(lbl.label_names, ARRAY[]::text[]) AS conversation_labels
      FROM omni.sales_orders o
      LEFT JOIN public.conversations c
        ON c.id = o.conversation_id AND c.account_id = o.account_id
      LEFT JOIN public.inboxes i
        ON i.id = COALESCE(o.inbox_id, c.inbox_id) AND i.account_id = o.account_id
      LEFT JOIN omni.workspace_memberships wm
        ON wm.account_id = o.account_id AND wm.user_id = COALESCE(o.agent_id, c.assignee_id)
      LEFT JOIN public.users u
        ON u.id = wm.user_id
      LEFT JOIN public.contacts ct
        ON ct.id = COALESCE(o.contact_id, c.contact_id) AND ct.account_id = o.account_id
      LEFT JOIN LATERAL (
        SELECT q.workgroup_id
        FROM omni.queue_entries q
        WHERE q.account_id = o.account_id AND q.conversation_id = o.conversation_id
        ORDER BY q.enqueued_at DESC, q.id DESC
        LIMIT 1
      ) qe ON o.conversation_id IS NOT NULL
      LEFT JOIN omni.workgroups wg_qe ON wg_qe.id = qe.workgroup_id AND wg_qe.account_id = o.account_id
      LEFT JOIN omni.workgroups wg_team
        ON wg_team.account_id = o.account_id AND wg_team.chatwoot_team_id = c.team_id
      LEFT JOIN LATERAL (
        SELECT array_agg(DISTINCT t.name) AS label_names
        FROM public.taggings tg
        INNER JOIN public.tags t ON t.id = tg.tag_id
        WHERE tg.taggable_type = 'Conversation'
          AND tg.context = 'labels'
          AND tg.taggable_id = c.id
      ) lbl ON c.id IS NOT NULL;
    SQL
  end

  def down
    execute 'DROP VIEW IF EXISTS analytics.sales_fact;'
    execute 'DROP VIEW IF EXISTS analytics.labels_fact;'
    execute 'DROP VIEW IF EXISTS analytics.messages_fts;'
    execute 'DROP VIEW IF EXISTS analytics.csat_fact;'
    execute 'DROP VIEW IF EXISTS analytics.agent_state_fact;'
    execute 'DROP VIEW IF EXISTS analytics.queue_fact;'
    execute 'DROP VIEW IF EXISTS analytics.conversations_fact;'
  end
end
