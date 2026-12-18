# frozen_string_literal: true

module Omni
  module Reports
    # All arithmetic is in epoch seconds (Float) over LogEntry structs;
    # converting Time objects per log per metric was a measurable part of
    # the round-6 adherence cost at scale.
    module AdherenceCalculator
      private

      def accumulate_shift_day(acc, shift, s_start, s_end, logs, now_epoch)
        start_epoch = s_start.to_f
        end_epoch = s_end.to_f
        eff_end = [end_epoch, now_epoch].min
        return if eff_end <= start_epoch

        acc[:shift_names] << shift.name
        # Cap scheduled seconds at eff_end so an in-progress shift never counts future hours (🟠 7).
        acc[:scheduled_sec] += (eff_end - start_epoch)
        acc[:in_shift_ready_sec] += overlap_seconds(logs, start_epoch, eff_end, states: %w[ready], now_epoch: now_epoch)

        day_end = [end_epoch + (4 * 3600), now_epoch].min
        acc[:day_ready_sec] += overlap_seconds(logs, start_epoch - (4 * 3600), day_end, states: %w[ready],
                                                                                        now_epoch: now_epoch)

        nr_min = overlap_seconds(logs, start_epoch, eff_end, states: %w[not_ready], now_epoch: now_epoch) / 60.0
        acc[:break_min] += nr_min
        acc[:break_overuse_min] += [nr_min - shift.break_allowance_min.to_f, 0.0].max
        record_attendance!(acc, logs, start_epoch, end_epoch, now_epoch)
      end

      def record_attendance!(acc, logs, start_epoch, end_epoch, now_epoch)
        late, early = compute_attendance_deltas(logs, start_epoch, end_epoch, now_epoch)
        if late.positive?
          acc[:late_login_min] += late
          acc[:late_login_count] += 1
        end
        return unless early.positive?

        acc[:early_logout_min] += early
        acc[:early_logout_count] += 1
      end

      def overlap_seconds(logs, win_start, win_end, states:, now_epoch:)
        return 0.0 if win_end <= win_start

        logs.sum do |log|
          next 0.0 unless states.include?(log.state)

          ov_start = [log.started_epoch, win_start].max
          ov_end = [log.ended_epoch || now_epoch, win_end].min
          ov_end > ov_start ? (ov_end - ov_start) : 0.0
        end
      end

      def compute_attendance_deltas(logs, start_epoch, end_epoch, now_epoch)
        first_start, last_end = attendance_bounds(logs, start_epoch, end_epoch, now_epoch)
        return [0.0, 0.0] if first_start.nil?

        late_min = first_start > start_epoch ? ((first_start - start_epoch) / 60.0) : 0.0
        early_min = end_epoch <= now_epoch && last_end < end_epoch ? ((end_epoch - last_end) / 60.0) : 0.0
        [late_min, early_min]
      end

      def attendance_bounds(logs, start_epoch, end_epoch, now_epoch)
        first_start = nil
        last_end = nil
        logs.each do |log|
          next unless %w[ready not_ready].include?(log.state)

          log_end = log.ended_epoch || now_epoch
          next unless log_end > start_epoch && log.started_epoch < end_epoch

          first_start = [first_start, log.started_epoch].compact.min
          last_end = [last_end, log_end].compact.max
        end
        [first_start, last_end]
      end

      def blank_accumulator
        {
          scheduled_sec: 0.0, in_shift_ready_sec: 0.0, day_ready_sec: 0.0,
          late_login_min: 0.0, late_login_count: 0, early_logout_min: 0.0,
          early_logout_count: 0, break_min: 0.0, break_overuse_min: 0.0, shift_names: []
        }
      end

      def build_no_shift_row(agent)
        {
          user_id: agent.id, name: agent.name, email: agent.email, shift_status: 'no_shift',
          shift_name: nil, scheduled_min: 0, ready_min: 0, adherence_pct: nil, conformance_pct: nil,
          late_login_min: 0, late_login_count: 0, early_logout_min: 0, early_logout_count: 0,
          break_min: 0, break_overuse_min: 0
        }
      end

      def build_scheduled_row(agent, acc)
        sched = acc[:scheduled_sec]
        {
          user_id: agent.id, name: agent.name, email: agent.email, shift_status: 'scheduled',
          shift_name: acc[:shift_names].uniq.join(', '),
          scheduled_min: (sched / 60.0).round(1),
          ready_min: (acc[:in_shift_ready_sec] / 60.0).round(1),
          adherence_pct: [(acc[:in_shift_ready_sec] / sched) * 100.0, 100.0].min.round(1),
          conformance_pct: ((acc[:day_ready_sec] / sched) * 100.0).round(1),
          late_login_min: acc[:late_login_min].round(1), late_login_count: acc[:late_login_count],
          early_logout_min: acc[:early_logout_min].round(1), early_logout_count: acc[:early_logout_count],
          break_min: acc[:break_min].round(1), break_overuse_min: acc[:break_overuse_min].round(1)
        }
      end
    end
  end
end
