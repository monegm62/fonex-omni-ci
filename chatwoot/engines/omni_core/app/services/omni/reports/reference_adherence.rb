# frozen_string_literal: true

module Omni
  module Reports
    # Reference Agents Adherence model (R7 B6, 04-adherence.md; shift
    # boundaries reworked in work order R8 B7). A "shift" is one agent's
    # working period, from omni.agent_state_logs:
    #   * it is dated by the local date (workspace timezone) of its first
    #     Ready/Not-Ready segment;
    #   * later segments on that date join it; a segment after midnight
    #     joins it only when the agent kept working: no logout since, the
    #     gap to the shift's last segment is at most
    #     SHIFT_CONTINUATION_GAP_SEC (a dropped connection is not a new
    #     shift, going home without logging out is) and the shift is not
    #     older than MAX_SHIFT_SEC. So an overnight shift is ONE shift for
    #     the Not Ready limit;
    #   * a logout (Offline) closes the running shift, also after midnight;
    #   * Disconnected time is not loaded: it counts as neither Ready nor
    #     Not Ready and never closes a shift by itself.
    # A shift is reported whole when its date is inside the requested
    # range, and not at all otherwise, so the same logs give the same
    # totals whatever range is asked for. Rows are loaded one local day
    # before and after the range to see where a shift started and ended.
    # Not Ready Adherence is Within Limit / Warning / Exceeded by total Not
    # Ready minutes against the workspace thresholds (defaults 45/60).
    class ReferenceAdherence
      include ReferenceAdherenceRows

      SHIFT_CONTINUATION_GAP_SEC = 2 * 3600.0
      MAX_SHIFT_SEC = 24 * 3600.0
      WORK_STATES_SQL = "state IN ('ready', 'not_ready', 'offline')"

      def initialize(scope:, agents:, from_date:, to_date:)
        @scope = scope
        @agents = agents
        @names = agents.to_h { |agent| [agent.id, agent.name] }
        @from_date = from_date
        @to_date = to_date
        @load_start = scope.local_midnight_utc(from_date - 1)
        @load_end = scope.local_midnight_utc(to_date + 2)
        @now = Time.current.to_f
        @thresholds = (scope.setting || Omni::WorkspaceSetting.new(account_id: scope.account.id)).resolved_not_ready_thresholds
      end

      def call
        shifts = build_shifts
        {
          thresholds: @thresholds,
          kpis: build_kpis(shifts),
          status_distribution: build_distribution(shifts),
          score_card: build_score_card(shifts),
          details: shifts.map { |shift| detail_row(shift) },
          breaks: build_breaks(shifts)
        }
      end

      private

      def build_shifts
        return [] if @agents.empty?

        accs = {}
        running = {}
        load_rows.each { |row| accumulate(accs, running, row) }
        accs.values.select { |acc| acc[:first_start] && acc[:shift_date].between?(@from_date, @to_date) }
            .map { |acc| finalize_shift(acc) }
            .sort_by { |shift| [shift[:name].to_s, shift[:shift_date]] }
      end

      def load_rows
        ids = @agents.map(&:id)
        rows = select_rows(ids, 'started_at < ? AND (ended_at IS NULL OR ended_at > ?)', [@load_start, @load_start]) +
               select_rows(ids, 'started_at >= ? AND started_at < ?', [@load_start, @load_end])
        rows.sort_by { |row| row[2].to_f }
      end

      def select_rows(agent_ids, started_cond, binds)
        sql = ActiveRecord::Base.sanitize_sql_array([<<~SQL, @scope.account.id, agent_ids, *binds])
          SELECT user_id, state,
                 EXTRACT(EPOCH FROM started_at), EXTRACT(EPOCH FROM ended_at),
                 reason_name_snapshot
          FROM omni.agent_state_logs
          WHERE account_id = ? AND user_id IN (?) AND #{WORK_STATES_SQL} AND #{started_cond}
        SQL
        ActiveRecord::Base.connection.select_rows(sql)
      end

      def accumulate(accs, running, row)
        user_id, state, started, ended, reason = row
        user_id = user_id.to_i
        started = started.to_f
        return close_shift(running, user_id, started) if state == 'offline'

        acc = shift_for(accs, running, user_id, started)
        accumulate_segment(acc, state, started, ended&.to_f, reason)
      end

      # A logout closes the agent's running shift, also after midnight.
      def close_shift(running, user_id, logout_at)
        acc = running.delete(user_id)
        return unless acc && acc[:last_end] && logout_at >= acc[:last_end] - 1

        acc[:last_logout] = logout_at
      end

      def shift_for(accs, running, user_id, started)
        date = local_date(started)
        acc = running[user_id]
        acc = (accs[[user_id, date]] ||= blank_shift(user_id, date)) unless acc && continues?(acc, date, started)
        running[user_id] = acc
      end

      def continues?(acc, date, started)
        return true if acc[:shift_date] == date

        return false if acc[:last_end].blank? || started - acc[:first_start] >= MAX_SHIFT_SEC

        started <= acc[:last_end] + SHIFT_CONTINUATION_GAP_SEC
      end

      def accumulate_segment(acc, state, started, ended, reason)
        eff_end = [ended || @now, @now].min
        return if eff_end <= started

        acc[:first_start] = [acc[:first_start], started].compact.min
        acc[:last_end] = [acc[:last_end], eff_end].compact.max
        acc[:open] = true if ended.nil?
        return acc[:ready_sec] += eff_end - started if state == 'ready'

        add_break(acc, started, eff_end, reason, open: ended.nil?)
      end

      def add_break(acc, started, eff_end, reason, open:)
        duration = eff_end - started
        acc[:not_ready_sec] += duration
        acc[:longest_not_ready_sec] = [acc[:longest_not_ready_sec], duration].max
        acc[:breaks] << { start: started, end: open ? nil : eff_end, duration_sec: duration, reason: reason }
      end

      def blank_shift(user_id, date)
        {
          user_id: user_id, name: @names[user_id], shift_date: date,
          first_start: nil, last_end: nil, last_logout: nil, open: false,
          ready_sec: 0.0, not_ready_sec: 0.0, longest_not_ready_sec: 0.0, breaks: []
        }
      end

      def finalize_shift(acc)
        complete = !acc[:open] && acc[:last_logout] && acc[:last_end] && acc[:last_logout] >= acc[:last_end] - 1
        end_epoch = if complete
                      acc[:last_logout]
                    elsif !acc[:open]
                      acc[:last_end]
                    end
        acc.merge(
          complete: complete ? true : false,
          end_epoch: end_epoch,
          shift_sec: [(end_epoch || @now) - acc[:first_start], 0.0].max,
          status: status_for(acc[:not_ready_sec] / 60.0)
        )
      end

      def status_for(not_ready_min)
        return 'within_limit' if not_ready_min <= @thresholds[:warning_min]
        return 'warning' if not_ready_min <= @thresholds[:exceeded_min]

        'exceeded'
      end

      # Local date of an epoch, via precomputed local-midnight boundaries
      # (no per-row timezone conversion). The boundaries cover the loaded
      # range: one local day before the first date to two after the last.
      def local_date(epoch)
        idx = day_boundaries.bsearch_index { |boundary| boundary > epoch } || day_boundaries.size
        @from_date - 1 + (idx - 1)
      end

      def day_boundaries
        @day_boundaries ||= ((@from_date - 1)..(@to_date + 2)).map { |date| @scope.local_midnight_utc(date).to_f }
      end
    end
  end
end
