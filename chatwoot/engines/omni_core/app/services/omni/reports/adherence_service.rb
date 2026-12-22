# frozen_string_literal: true

module Omni
  module Reports
    class AdherenceService
      include AdherenceCalculator

      MAX_RANGE_DAYS = 92
      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100
      TABS = %w[adherence_performance not_ready_breakdown schedule_adherence].freeze
      LogEntry = Struct.new(:state, :started_epoch, :ended_epoch)

      def initialize(scope:)
        @scope = scope
      end

      # Tab 1/2 are the reference model (R7 B6, ReferenceAdherence);
      # tab 3 keeps our scheduled-shift adherence. Only the requested
      # tab is computed, so the measured scheduled path (load spec,
      # no tab) never pays for the reference aggregation and vice versa.
      def call(params = {}, export_limit: nil)
        _window_start, _window_end, from_date, to_date = @scope.date_range_utc(
          params[:from], params[:to], default_days: 7, max_days: MAX_RANGE_DAYS
        )
        tab = TABS.include?(params[:tab].to_s) ? params[:tab].to_s : 'schedule_adherence'
        agents = load_scoped_agents(params)
        base = { tab: tab, from: from_date.iso8601, to: to_date.iso8601, timezone: @scope.timezone }
        if tab != 'schedule_adherence'
          reference = ReferenceAdherence.new(scope: @scope, agents: agents, from_date: from_date, to_date: to_date).call
          return base.merge(kpis: build_summary_kpis([]), agents: [],
                            reference: paginate_reference(reference, tab, params, export_limit))
        end

        base.merge(schedule_payload(agents, from_date, to_date))
      end

      private

      # The active reference tab's table is paged on the server (work order
      # R8 F14): Details on the adherence tab, breaks on the breakdown tab.
      # Exports pass export_limit and get the first export_limit rows. The
      # other tab's table is not sent at all.
      def paginate_reference(reference, tab, params, export_limit)
        key, other = tab == 'not_ready_breakdown' ? %i[breaks details] : %i[details breaks]
        rows = reference[key]
        per_page = export_limit || (params[:per_page].to_i.between?(1, MAX_PER_PAGE) ? params[:per_page].to_i : DEFAULT_PER_PAGE)
        page = export_limit ? 1 : [params[:page].to_i, 1].max
        reference.merge(
          key => rows.slice((page - 1) * per_page, per_page) || [], other => [],
          pagination: { page: page, per_page: per_page, total: rows.size,
                        total_pages: rows.empty? ? 1 : (rows.size.to_f / per_page).ceil }
        )
      end

      def schedule_payload(agents, from_date, to_date)
        agent_ids = agents.map(&:id)
        schedules_by_user = load_schedules(agent_ids, from_date, to_date)
        logs_by_user = load_state_logs(agent_ids, schedules_by_user, from_date, to_date)
        rows = agents.map do |agent|
          compute_agent_row(agent, schedules_by_user.fetch(agent.id, []), logs_by_user.fetch(agent.id, []), from_date, to_date)
        end
        { kpis: build_summary_kpis(rows), agents: rows, reference: nil }
      end

      def load_scoped_agents(params)
        member_ids = @scope.scoped_agent_ids(params)
        return [] if member_ids.empty?

        ::User.where(id: member_ids).order(:name).select(:id, :name, :email).to_a
      end

      def load_schedules(agent_ids, from_date, to_date)
        return {} if agent_ids.empty?

        tbl = Omni::ShiftSchedule.arel_table
        Omni::ShiftSchedule
          .for_account(@scope.account.id)
          .where(user_id: agent_ids)
          .where(tbl[:effective_from].lteq(to_date))
          .where(tbl[:effective_to].eq(nil).or(tbl[:effective_to].gteq(from_date)))
          .includes(:shift)
          .group_by(&:user_id)
      end

      # Only logs that can overlap a scheduled shift window (plus the
      # calculator's +-4h margin) are loaded, bounded by the actual
      # schedules instead of a padded date range. The load itself is two
      # index-friendly halves instead of one
      # `started_at < end AND (ended_at IS NULL OR ended_at > start)`
      # predicate, which scanned every historical log of the agent
      # (round 6: 783ms on the CI runner for one day). Logs that start
      # inside the window come from the (account, user, started_at)
      # indexes; the few that started earlier but still
      # overlap (long-running / still open) come from the ended_at and
      # open-log indexes. Epoch seconds are selected directly so Ruby
      # never type-casts tens of thousands of timestamps, as float8 so they
      # arrive as Floats and not as strings; Ruby does the only sort.
      def load_state_logs(agent_ids, schedules_by_user, from_date, to_date)
        return {} if agent_ids.empty?

        bounds = schedule_window_bounds(schedules_by_user, from_date, to_date)
        return {} unless bounds

        start_utc, end_utc = bounds
        rows = select_log_rows(agent_ids, start_utc, end_utc, carry_over: true) +
               select_log_rows(agent_ids, start_utc, end_utc, carry_over: false)
        rows.sort_by { |row| row[2] }.each_with_object(Hash.new { |h, k| h[k] = [] }) do |(uid, state, started, ended), map|
          map[uid.to_i] << LogEntry.new(state, started.to_f, ended&.to_f)
        end
      end

      def schedule_window_bounds(schedules_by_user, from_date, to_date)
        starts = []
        ends = []
        schedules_by_user.each_value do |schedules|
          (from_date..to_date).each do |local_date|
            sched = schedules.find { |s| s.active_on?(local_date) && s.shift&.active? && s.shift.applies_to_wday?(local_date.wday) }
            next unless sched

            s_start, s_end = sched.shift.window_for_date(local_date)
            starts << (s_start - 4.hours)
            ends << (s_end + 4.hours)
          end
        end
        starts.empty? ? nil : [starts.min, ends.max]
      end

      def select_log_rows(agent_ids, start_utc, end_utc, carry_over:)
        started_cond = carry_over ? 'started_at < ? AND (ended_at IS NULL OR ended_at > ?)' : 'started_at >= ? AND started_at < ?'
        started_binds = carry_over ? [start_utc, start_utc] : [start_utc, end_utc]
        sql = ActiveRecord::Base.sanitize_sql_array([<<~SQL, @scope.account.id, agent_ids, *started_binds])
          SELECT user_id, state,
                 EXTRACT(EPOCH FROM started_at)::float8, EXTRACT(EPOCH FROM ended_at)::float8
          FROM omni.agent_state_logs
          WHERE account_id = ? AND user_id IN (?) AND #{started_cond}
        SQL
        ActiveRecord::Base.connection.select_rows(sql)
      end

      def compute_agent_row(agent, schedules, logs, from_date, to_date)
        now_epoch = Time.current.to_f
        acc = blank_accumulator
        # Logs are sorted by start; walk them once, keeping only those
        # that can overlap the current shift day (plus its +-4h margin),
        # instead of re-scanning every log for every day and metric.
        log_idx = 0
        active_logs = []
        (from_date..to_date).each do |local_date|
          sched = schedules.find { |s| s.active_on?(local_date) && s.shift&.active? && s.shift.applies_to_wday?(local_date.wday) }
          next unless sched

          s_start, s_end = sched.shift.window_for_date(local_date)
          window_start = s_start.to_f - (4 * 3600)
          window_end = s_end.to_f + (4 * 3600)
          while log_idx < logs.size && logs[log_idx].started_epoch < window_end
            active_logs << logs[log_idx]
            log_idx += 1
          end
          active_logs.reject! { |log| (log.ended_epoch || now_epoch) <= window_start }
          accumulate_shift_day(acc, sched.shift, s_start, s_end, active_logs, now_epoch)
        end
        acc[:scheduled_sec] <= 0 ? build_no_shift_row(agent) : build_scheduled_row(agent, acc)
      end

      def build_summary_kpis(all_rows)
        scheduled = all_rows.select { |r| r[:shift_status] == 'scheduled' }
        {
          total_agents: all_rows.size,
          scheduled_agents: scheduled.size,
          unscheduled_agents: all_rows.size - scheduled.size,
          avg_adherence_pct: average_field(scheduled, :adherence_pct),
          avg_conformance_pct: average_field(scheduled, :conformance_pct),
          total_late_logins: scheduled.sum { |r| r[:late_login_count] },
          total_early_logouts: scheduled.sum { |r| r[:early_logout_count] },
          total_break_overuse_min: scheduled.sum { |r| r[:break_overuse_min] }.round(1)
        }
      end

      def average_field(rows, key)
        return nil if rows.empty?

        (rows.sum { |r| r[key] } / rows.size.to_f).round(1)
      end
    end
  end
end
