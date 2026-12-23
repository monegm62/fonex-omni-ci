# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Work order R8 B12: the analytics fact view is created by migrations as
# frozen SQL text. This spec rebuilds the view SELECT from the live
# Omni::Reports::ConversationMetrics::METRIC_SQL and fails when the constant
# changes without a new migration that re-creates the view. The builder lives
# here, not in app/, because nothing at runtime needs it (ponytail review).
module OmniFactViewSql
  module_function

  CONVS_SQL = <<~SQL
    WITH convs AS (
      SELECT c.id, c.account_id, c.display_id, c.inbox_id, c.assignee_id, c.contact_id,
             c.team_id, c.status, c.created_at, c.status_changed_at,
             c.first_reply_created_at, c.last_activity_at
      FROM public.conversations c
    ),
  SQL

  OUTER_SQL = <<~SQL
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

  def select_sql
    metric_sql = Omni::Reports::ConversationMetrics::METRIC_SQL
                 .gsub('__ACCOUNT_ID__', 'c.account_id')
                 .gsub('__WINDOW_START__', "'-infinity'::timestamp")
    "#{CONVS_SQL}#{metric_sql.chomp}\n#{OUTER_SQL}"
  end
end

RSpec.describe OmniFactViewSql do
  def view_definition(name)
    ActiveRecord::Base.connection.select_value("SELECT pg_get_viewdef('#{name}'::regclass, true)")
  end

  it 'builds the same view as the one the migrations created' do
    ActiveRecord::Base.connection.execute("CREATE TEMP VIEW omni_fact_view_probe AS\n#{described_class.select_sql}")

    expect(view_definition('omni_fact_view_probe')).to eq(view_definition('analytics.conversations_fact'))
  end
end
