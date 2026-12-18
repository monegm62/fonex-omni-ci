# frozen_string_literal: true

module Omni
  module Reports
    # The `base` CTE for reports, from omni.conversation_report_metrics (load
    # spec, round 9). Conversations listed in omni.report_metrics_dirty are
    # computed live with ConversationMetrics::METRIC_SQL; every other one is
    # read from its stored row. Both halves give the same columns, so callers
    # see the same `base` as before and the numbers stay exact before the
    # refresher has caught up. wait_sec depends on the clock and is computed
    # here, never stored.
    module StoredMetrics
      module_function

      STORED_COLUMNS = %w[
        account_id display_id inbox_id assignee_id contact_id team_id status created_at first_reply_created_at
        status_changed_at workgroup_id latest_queue_entry_id latest_queue_status latest_enqueued_at
        latest_assigned_at latest_abandoned_at latest_completed_at latest_handover_count is_routed is_abandoned
        is_handled_by_agent resolved_at first_response_sec resolution_time_sec handle_time_sec
      ].freeze
      # last_activity_at changes on every message and no report reads it from
      # the base, so it is not stored and the stored half returns NULL.
      BASE_COLUMNS = (%w[conversation_id last_activity_at wait_sec] + STORED_COLUMNS).freeze

      def base_cte(account_id:, start_utc:, end_utc:, conv_clauses: [], conv_binds: [])
        clauses = ['c.account_id = ?', 'c.created_at >= ?', 'c.created_at < ?', *conv_clauses]
        window_binds = [account_id, start_utc, end_utc, *conv_binds]
        live_sql, live_binds = ConversationMetrics.live_base_cte(
          account_id: account_id, start_utc: start_utc, end_utc: end_utc,
          conv_clauses: [*conv_clauses, 'c.id IN (SELECT conversation_id FROM report_dirty)'], conv_binds: conv_binds
        )
        live_sql = live_sql.sub(/\AWITH convs AS/, 'convs AS').sub(/^\s*base AS \(/, 'base_live AS (')
        sql = <<~SQL
          WITH report_dirty AS MATERIALIZED (
            SELECT conversation_id FROM omni.report_metrics_dirty WHERE account_id = ?
          ),
          #{live_sql},
          base_stored AS (
            SELECT c.id AS conversation_id, NULL::timestamp AS last_activity_at, #{wait_sql},
                   #{STORED_COLUMNS.map { |col| "c.#{col}" }.join(', ')}
            FROM omni.conversation_report_metrics c
            LEFT JOIN public.inboxes i ON i.id = c.inbox_id AND i.account_id = c.account_id
            WHERE #{clauses.join(' AND ')}
              AND NOT EXISTS (SELECT 1 FROM report_dirty d WHERE d.conversation_id = c.id)
          ),
          base AS (
            SELECT #{BASE_COLUMNS.join(', ')} FROM base_stored
            UNION ALL
            SELECT #{BASE_COLUMNS.join(', ')} FROM base_live
          )
        SQL
        [sql, [account_id, *live_binds, *window_binds]]
      end

      # Same definition as wait_sec in METRIC_SQL: latest-entry enqueue to
      # assignment / abandonment / completion, or to now; NULL when never queued.
      def wait_sql
        <<~SQL.squish
          CASE WHEN c.is_routed
               THEN EXTRACT(EPOCH FROM (COALESCE(c.latest_assigned_at, c.latest_abandoned_at,
                    c.latest_completed_at, NOW()) - c.latest_enqueued_at))::double precision
          END AS wait_sec
        SQL
      end
    end
  end
end
