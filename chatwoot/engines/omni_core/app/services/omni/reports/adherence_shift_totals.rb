# frozen_string_literal: true

module Omni
  module Reports
    # Ready / not-ready seconds and the first / last activity of each scheduled
    # shift day, summed in the database. Loading the logs into Ruby cost most of
    # the adherence report (33k logs for 100 agents over two working days).
    class AdherenceShiftTotals
      EMPTY = { ready: 0.0, not_ready: 0.0, day_ready: 0.0, first_start: nil, last_end: nil }.freeze
      # Time around the shift that still counts towards the day's ready time.
      MARGIN = "interval '4 hours'"
      IN_SHIFT = 'l.ended_at > d.shift_start AND l.started_at < d.shift_end'
      private_constant :MARGIN, :IN_SHIFT

      def initialize(account_id:, now:)
        @account_id = account_id
        @now = now
      end

      # windows: [[user_id, shift_start, shift_end], ...]
      # Returns { [user_id, shift_start epoch] => totals }.
      def call(windows)
        return {} if windows.empty?

        ActiveRecord::Base.connection.select_rows(sql(windows)).to_h do |user_id, start, ready, not_ready, day_ready, first, last|
          [[user_id.to_i, start.to_i],
           { ready: ready.to_f, not_ready: not_ready.to_f, day_ready: day_ready.to_f, first_start: first&.to_f, last_end: last&.to_f }]
        end
      end

      private

      # An agent has one state at a time (AgentStateService closes the open log
      # before it writes the next), so the only earlier log that can reach into a
      # day is the last one before it. Both parts are short index ranges, however
      # long the agent's history is.
      def sql(windows)
        ActiveRecord::Base.sanitize_sql_array([<<~SQL, { account_id: @account_id, now: @now }])
          WITH shift_days AS MATERIALIZED (
            SELECT user_id, shift_start, shift_end,
                   LEAST(shift_end, CAST(:now AS timestamp)) AS counted_end,
                   shift_start - #{MARGIN} AS day_start,
                   shift_end + #{MARGIN} AS day_limit,
                   LEAST(shift_end + #{MARGIN}, CAST(:now AS timestamp)) AS day_end
            FROM (VALUES #{values(windows)}) AS w (user_id, shift_start, shift_end)
          )
          SELECT d.user_id, date_part('epoch', d.shift_start),
                 #{seconds('shift_start', 'counted_end')} FILTER (WHERE l.state = 'ready'),
                 #{seconds('shift_start', 'counted_end')} FILTER (WHERE l.state = 'not_ready'),
                 #{seconds('day_start', 'day_end')} FILTER (WHERE l.state = 'ready'),
                 date_part('epoch', MIN(l.started_at) FILTER (WHERE #{IN_SHIFT})),
                 date_part('epoch', MAX(l.ended_at) FILTER (WHERE #{IN_SHIFT}))
          FROM shift_days d
          CROSS JOIN LATERAL (
            #{logs('g.started_at >= d.day_start AND g.started_at < d.day_limit')}
            UNION ALL
            (#{logs('g.started_at < d.day_start')} ORDER BY g.started_at DESC, g.id DESC LIMIT 1)
          ) l
          WHERE l.state IN ('ready', 'not_ready')
          GROUP BY d.user_id, d.shift_start
        SQL
      end

      def seconds(from, till)
        "SUM(GREATEST(date_part('epoch', LEAST(l.ended_at, d.#{till}) - GREATEST(l.started_at, d.#{from})), 0))"
      end

      def logs(condition)
        <<~SQL.squish
          SELECT g.state, g.started_at, COALESCE(g.ended_at, CAST(:now AS timestamp)) AS ended_at
          FROM omni.agent_state_logs g
          WHERE g.account_id = :account_id AND g.user_id = d.user_id AND #{condition}
        SQL
      end

      def values(windows)
        windows.map do |user_id, shift_start, shift_end|
          "(#{Integer(user_id)}::bigint, '#{shift_start.getutc.to_fs(:db)}'::timestamp, '#{shift_end.getutc.to_fs(:db)}'::timestamp)"
        end.join(', ')
      end
    end
  end
end
