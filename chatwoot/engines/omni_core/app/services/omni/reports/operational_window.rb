# frozen_string_literal: true

module Omni
  module Reports
    # The reference dashboards' "operational" window, shared by Live and
    # Historical so the split is defined once (work order R7 B9; it lived
    # in HistoricalAggregates since B5): a conversation is operational
    # when it was routed inside its inbox's working hours, judged at
    # enqueue time in the inbox timezone. An inbox without working hours
    # enabled is operational around the clock.
    #
    # Work order R8 (load spec): the working hours come with the inbox
    # row, as two 7-slot arrays of opening and closing minutes (index =
    # weekday + 1; NULL = closed that day, open all day = 0..1439),
    # instead of a second join on working_hours. That join made the
    # planner hash every conversation of the window to match a handful of
    # working-hours rows. The including query aliases the ConversationMetrics
    # base as `b` and joins inboxes with inboxes_join_sql (alias `i`).
    module OperationalWindow
      private

      def inboxes_join_sql
        hours = lambda do |minute_sql|
          <<~SQL.squish
            ARRAY(SELECT CASE WHEN wh.open_all_day THEN #{minute_sql.first}
                              WHEN wh.id IS NULL OR wh.closed_all_day THEN NULL
                              ELSE #{minute_sql.last} END
                  FROM generate_series(0, 6) AS d(dow)
                  LEFT JOIN public.working_hours wh
                    ON wh.inbox_id = ib.id AND wh.account_id = ib.account_id AND wh.day_of_week = d.dow
                  ORDER BY d.dow)
          SQL
        end
        <<~SQL.squish
          LEFT JOIN (
            SELECT ib.id, ib.account_id, ib.name, ib.channel_type,
                   COALESCE(ib.timezone, 'UTC') AS wh_timezone,
                   COALESCE(ib.working_hours_enabled, FALSE) AS wh_enabled,
                   #{hours.call(['0', 'wh.open_hour * 60 + wh.open_minutes'])} AS wh_open,
                   #{hours.call(['1439', 'wh.close_hour * 60 + wh.close_minutes'])} AS wh_close
            FROM public.inboxes ib
            WHERE ib.account_id = #{@scope.account.id.to_i}
          ) i ON i.id = b.inbox_id AND i.account_id = b.account_id
        SQL
      end

      def operational_sql
        enqueued_local = "((b.latest_enqueued_at AT TIME ZONE 'UTC') AT TIME ZONE COALESCE(i.wh_timezone, 'UTC'))"
        slot = "(EXTRACT(DOW FROM #{enqueued_local})::integer + 1)"
        minute_of_day = "(EXTRACT(HOUR FROM #{enqueued_local})::integer * 60 " \
                        "+ EXTRACT(MINUTE FROM #{enqueued_local})::integer)"
        <<~SQL.chomp
          COALESCE(b.is_routed AND (NOT COALESCE(i.wh_enabled, FALSE)
            OR #{minute_of_day} BETWEEN i.wh_open[#{slot}] AND i.wh_close[#{slot}]), FALSE)
        SQL
      end
    end
  end
end
