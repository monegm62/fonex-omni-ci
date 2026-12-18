# frozen_string_literal: true

# Precomputed per-conversation report metrics (work order R6 option, built in
# round 9 because the load spec measured Historical at 311–444 ms on 53k
# conversations: resolving the metrics on every report read is the cost).
#
# - omni.conversation_report_metrics holds one row per conversation, written
#   only by Omni::Reports::MetricsRefresher from the SAME ConversationMetrics
#   SQL the reports run, so there is still one calculation.
# - omni.report_metrics_dirty lists conversations whose stored row may be out of
#   date. Triggers on every table the metrics read mark them; reports compute
#   those conversations live and read the rest from the stored rows, so a
#   report is exact even before the refresher has run.
# - wait_sec depends on the clock for a waiting conversation, so it is never
#   stored: readers compute it from the stored queue timestamps.
class CreateConversationReportMetrics < ActiveRecord::Migration[7.0]
  CONVERSATION_COLUMNS = %w[status assignee_id team_id inbox_id contact_id display_id created_at
                            status_changed_at first_reply_created_at].freeze
  TRIGGERS = {
    'omni_report_metrics_dirty_workgroups' => 'omni.workgroups',
    'omni_report_metrics_dirty_reporting' => 'public.reporting_events',
    'omni_report_metrics_dirty_events' => 'omni.conversation_events',
    'omni_report_metrics_dirty_queue' => 'omni.queue_entries',
    'omni_report_metrics_dirty_conv_upd' => 'public.conversations',
    'omni_report_metrics_dirty_conv_ins_del' => 'public.conversations'
  }.freeze

  def up
    create_tables
    create_functions
    create_triggers
    execute 'INSERT INTO omni.report_metrics_dirty (conversation_id, account_id) SELECT id, account_id FROM public.conversations'
  end

  def down
    TRIGGERS.each { |name, table| execute "DROP TRIGGER IF EXISTS #{name} ON #{table}" }
    execute 'DROP FUNCTION IF EXISTS omni.mark_team_report_metrics_dirty()'
    execute 'DROP FUNCTION IF EXISTS omni.mark_report_metrics_dirty()'
    execute 'DROP TABLE IF EXISTS omni.report_metrics_dirty'
    execute 'DROP TABLE IF EXISTS omni.conversation_report_metrics'
  end

  private

  def create_tables
    execute <<~SQL
      CREATE TABLE omni.conversation_report_metrics (
        id bigint PRIMARY KEY, account_id bigint NOT NULL, display_id integer, inbox_id bigint,
        assignee_id bigint, contact_id bigint, team_id bigint, status integer, created_at timestamp NOT NULL,
        first_reply_created_at timestamp, status_changed_at timestamp, workgroup_id bigint,
        latest_queue_entry_id bigint, latest_queue_status character varying, latest_enqueued_at timestamp,
        latest_assigned_at timestamp, latest_abandoned_at timestamp, latest_completed_at timestamp,
        latest_handover_count integer, is_routed boolean, is_abandoned boolean, is_handled_by_agent boolean,
        resolved_at timestamp, first_response_sec double precision, resolution_time_sec double precision,
        handle_time_sec double precision, refreshed_at timestamp NOT NULL DEFAULT now()
      );
      CREATE INDEX idx_omni_conv_report_metrics_account_created
        ON omni.conversation_report_metrics (account_id, created_at);
      CREATE TABLE omni.report_metrics_dirty (
        conversation_id bigint PRIMARY KEY,
        account_id bigint NOT NULL,
        marked_at timestamp NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX idx_omni_report_metrics_dirty_account ON omni.report_metrics_dirty (account_id, marked_at);
    SQL
  end

  def create_functions
    execute <<~SQL
      CREATE FUNCTION omni.mark_report_metrics_dirty() RETURNS trigger LANGUAGE plpgsql AS $fn$
      DECLARE
        row_data record;
        conv_id bigint;
      BEGIN
        IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
        IF TG_TABLE_NAME = 'conversations' THEN conv_id := row_data.id; ELSE conv_id := row_data.conversation_id; END IF;
        IF conv_id IS NOT NULL THEN
          INSERT INTO omni.report_metrics_dirty (conversation_id, account_id) VALUES (conv_id, row_data.account_id)
          ON CONFLICT (conversation_id) DO UPDATE SET marked_at = clock_timestamp();
        END IF;
        RETURN NULL;
      END
      $fn$;

      CREATE FUNCTION omni.mark_team_report_metrics_dirty() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF TG_OP <> 'INSERT' AND OLD.chatwoot_team_id IS NOT NULL THEN
          INSERT INTO omni.report_metrics_dirty (conversation_id, account_id)
          SELECT c.id, c.account_id FROM public.conversations c
          WHERE c.account_id = OLD.account_id AND c.team_id = OLD.chatwoot_team_id
          ON CONFLICT (conversation_id) DO UPDATE SET marked_at = clock_timestamp();
        END IF;
        IF TG_OP <> 'DELETE' AND NEW.chatwoot_team_id IS NOT NULL THEN
          INSERT INTO omni.report_metrics_dirty (conversation_id, account_id)
          SELECT c.id, c.account_id FROM public.conversations c
          WHERE c.account_id = NEW.account_id AND c.team_id = NEW.chatwoot_team_id
          ON CONFLICT (conversation_id) DO UPDATE SET marked_at = clock_timestamp();
        END IF;
        RETURN NULL;
      END
      $fn$;
    SQL
  end

  def create_triggers
    row_trigger = 'FOR EACH ROW EXECUTE FUNCTION omni.mark_report_metrics_dirty()'
    execute <<~SQL
      CREATE TRIGGER omni_report_metrics_dirty_conv_ins_del AFTER INSERT OR DELETE ON public.conversations #{row_trigger};
      CREATE TRIGGER omni_report_metrics_dirty_conv_upd AFTER UPDATE OF #{CONVERSATION_COLUMNS.join(', ')}
        ON public.conversations #{row_trigger};
      CREATE TRIGGER omni_report_metrics_dirty_queue AFTER INSERT OR UPDATE OR DELETE ON omni.queue_entries #{row_trigger};
      CREATE TRIGGER omni_report_metrics_dirty_events AFTER INSERT OR UPDATE OR DELETE ON omni.conversation_events
        #{row_trigger};
      CREATE TRIGGER omni_report_metrics_dirty_reporting AFTER INSERT OR UPDATE OR DELETE ON public.reporting_events
        #{row_trigger};
      CREATE TRIGGER omni_report_metrics_dirty_workgroups AFTER INSERT OR DELETE OR UPDATE OF chatwoot_team_id
        ON omni.workgroups FOR EACH ROW EXECUTE FUNCTION omni.mark_team_report_metrics_dirty();
    SQL
  end
end
