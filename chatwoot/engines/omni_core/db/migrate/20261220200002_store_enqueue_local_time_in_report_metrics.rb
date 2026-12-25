# frozen_string_literal: true

# CI run 50332049286: the "operational" (working-hours) split converted every
# row's latest enqueue time to its inbox timezone at read time, through a
# per-row LATERAL (about 100 ms of Historical on 51k rows). The stored row now
# keeps that enqueue time's weekday and minute of day in the inbox timezone;
# readers compare them with the inbox's working-hours arrays (integers only).
# The working hours themselves are still read at query time, so editing them
# needs no recompute; changing an inbox's timezone re-marks (new trigger) only
# its stored rows that have an enqueue time, the only rows whose local weekday/
# minute depends on it, and they are computed live until the refresher stores
# them. Marking every conversation of a mature inbox in one statement could
# exceed the 14 s statement_timeout.
class StoreEnqueueLocalTimeInReportMetrics < ActiveRecord::Migration[7.0]
  def up
    execute <<~SQL
      ALTER TABLE omni.conversation_report_metrics
        ADD COLUMN enqueued_local_dow smallint, ADD COLUMN enqueued_local_minute smallint;

      UPDATE omni.conversation_report_metrics m
      SET enqueued_local_dow = EXTRACT(DOW FROM l.loc)::smallint,
          enqueued_local_minute = (EXTRACT(HOUR FROM l.loc)::integer * 60 + EXTRACT(MINUTE FROM l.loc)::integer)::smallint
      FROM (
        SELECT m2.id,
               (m2.latest_enqueued_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(i.timezone, 'UTC') AS loc
        FROM omni.conversation_report_metrics m2
        LEFT JOIN public.inboxes i ON i.id = m2.inbox_id AND i.account_id = m2.account_id
        WHERE m2.latest_enqueued_at IS NOT NULL
      ) l
      WHERE l.id = m.id;

      CREATE FUNCTION omni.mark_inbox_report_metrics_dirty() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        INSERT INTO omni.report_metrics_dirty (conversation_id, account_id)
        SELECT m.id, m.account_id FROM omni.conversation_report_metrics m
        WHERE m.account_id = NEW.account_id AND m.inbox_id = NEW.id AND m.latest_enqueued_at IS NOT NULL
        ON CONFLICT (conversation_id) DO UPDATE SET marked_at = clock_timestamp();
        RETURN NULL;
      END
      $fn$;

      CREATE TRIGGER omni_report_metrics_dirty_inbox_tz AFTER UPDATE OF timezone ON public.inboxes
        FOR EACH ROW WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
        EXECUTE FUNCTION omni.mark_inbox_report_metrics_dirty();
    SQL
  end

  def down
    execute <<~SQL
      DROP TRIGGER IF EXISTS omni_report_metrics_dirty_inbox_tz ON public.inboxes;
      DROP FUNCTION IF EXISTS omni.mark_inbox_report_metrics_dirty();
      ALTER TABLE omni.conversation_report_metrics
        DROP COLUMN IF EXISTS enqueued_local_dow, DROP COLUMN IF EXISTS enqueued_local_minute;
    SQL
  end
end
