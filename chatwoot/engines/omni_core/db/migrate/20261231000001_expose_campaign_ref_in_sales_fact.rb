# frozen_string_literal: true

# Replaces analytics.sales_fact so a conversation tagged with custom_attributes.campaign_id
# exposes campaign_ref when the sales order does not carry one explicitly.
# Exact same columns, order, and types as 20261220000004_create_analytics_views.rb.
class ExposeCampaignRefInSalesFact < ActiveRecord::Migration[7.0]
  def up
    expr = "COALESCE(NULLIF(o.campaign_ref, ''), NULLIF(c.custom_attributes ->> 'campaign_id', ''))" \
           '::character varying AS campaign_ref'
    execute view_sql(expr)
  end

  def down
    execute view_sql('o.campaign_ref')
  end

  private

  def view_sql(campaign_ref_expr)
    <<~SQL
      CREATE OR REPLACE VIEW analytics.sales_fact AS
      SELECT
        o.account_id,
        o.id AS order_id,
        o.external_order_id,
        o.source_platform,
        o.status,
        o.currency,
        o.amount_cents,
        #{campaign_ref_expr},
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
end
