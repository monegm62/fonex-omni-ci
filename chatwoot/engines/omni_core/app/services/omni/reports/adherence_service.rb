# frozen_string_literal: true

module Omni
  module Reports
    class AdherenceService
      include AdherenceCalculator

      MAX_RANGE_DAYS = 92
      DEFAULT_PER_PAGE = 25
      MAX_PER_PAGE = 100
      TABS = %w[adherence_performance not_ready_breakdown schedule_adherence].freeze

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
        now = Time.current
        days_by_user = load_schedules(agents.map(&:id), from_date, to_date)
                       .transform_values { |schedules| shift_days(schedules, from_date, to_date) }
        windows = days_by_user.flat_map { |user_id, days| days.map { |_shift, s_start, s_end| [user_id, s_start, s_end] } }
        totals = AdherenceShiftTotals.new(account_id: @scope.account.id, now: now).call(windows)
        rows = agents.map { |agent| compute_agent_row(agent, days_by_user.fetch(agent.id, []), totals, now.to_f) }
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

      # [[shift, start, end], ...] for the working days of the range.
      def shift_days(schedules, from_date, to_date)
        (from_date..to_date).filter_map do |local_date|
          sched = schedules.find { |s| s.active_on?(local_date) && s.shift&.active? && s.shift.applies_to_wday?(local_date.wday) }
          [sched.shift, *sched.shift.window_for_date(local_date)] if sched
        end
      end

      def compute_agent_row(agent, days, totals, now_epoch)
        acc = blank_accumulator
        days.each do |shift, s_start, s_end|
          day_totals = totals.fetch([agent.id, s_start.to_i], AdherenceShiftTotals::EMPTY)
          accumulate_shift_day(acc, shift, s_start, s_end, day_totals, now_epoch)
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
