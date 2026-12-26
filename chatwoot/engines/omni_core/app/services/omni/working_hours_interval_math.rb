# frozen_string_literal: true

module Omni
  # F2: computes exact open working-hours seconds between two UTC timestamps,
  # supporting 24h schedules, overnight shifts, closed days, and DST transitions.
  module WorkingHoursIntervalMath
    def open_seconds_between(from_time, to_time, max_days: 14)
      return 0 if from_time >= to_time

      start_utc = [from_time.utc, to_time.utc - max_days.days].max
      end_utc = to_time.utc
      schedule = active_schedule
      return (end_utc - start_utc).to_i if schedule.blank? && !@inbox&.working_hours_enabled?

      sum_schedule_open_seconds(schedule, timezone_name, start_utc, end_utc)
    end

    # The moment `seconds` of open time after `from_time` are over; nil if the hours never give that much.
    def add_open_seconds(from_time, seconds, max_days: 800)
      from = from_time.utc
      days_map = active_schedule.is_a?(Hash) && schedule_days_map(active_schedule)
      return from + seconds unless days_map

      tz = TZInfo::Timezone.get(timezone_name)
      left = seconds
      cursor = from
      first_date = tz.to_local(from).to_date - 1
      (first_date..(first_date + max_days)).each do |date|
        interval = day_open_interval_utc(tz, date, days_map[Omni::WorkingHours::DAYS[date.wday]])
        next unless interval && interval[1] > cursor

        start = [interval[0], cursor].max
        return start + left if interval[1] - start >= left

        left -= interval[1] - start
        cursor = interval[1]
      end
      nil
    rescue TZInfo::InvalidTimezoneIdentifier
      from_time.utc + seconds
    end

    private

    def sum_schedule_open_seconds(schedule, tz_name, start_utc, end_utc)
      return (end_utc - start_utc).to_i unless schedule.is_a?(Hash)

      days_map = schedule_days_map(schedule)
      return (end_utc - start_utc).to_i unless days_map

      tz = TZInfo::Timezone.get(tz_name)
      first_date = tz.to_local(start_utc).to_date - 1
      last_date = tz.to_local(end_utc).to_date
      (first_date..last_date).sum do |date|
        interval = day_open_interval_utc(tz, date, days_map[Omni::WorkingHours::DAYS[date.wday]])
        next 0 unless interval

        overlap_start = [interval[0], start_utc].max
        overlap_end = [interval[1], end_utc].min
        overlap_end > overlap_start ? (overlap_end - overlap_start).to_i : 0
      end
    rescue TZInfo::InvalidTimezoneIdentifier
      (end_utc - start_utc).to_i
    end

    def schedule_days_map(schedule)
      data = schedule.deep_stringify_keys
      return data['days'] if data['days'].is_a?(Hash)
      return nil unless data['mode'].to_s == 'same' && data['open'].present? && data['close'].present?

      win = { 'open' => data['open'].to_s, 'close' => data['close'].to_s }
      Omni::WorkingHours::DAYS.index_with { win }
    end

    def day_open_interval_utc(zone, date, window)
      return nil unless window.is_a?(Hash)

      open_m = to_minutes(window['open'])
      close_m = to_minutes(window['close'])
      return nil unless open_m && close_m

      open_utc = Omni::Shift.safe_local_to_utc(zone, date, open_m / 60, open_m % 60, 0, pick: :first)
      end_date = close_m <= open_m || close_m == 1440 ? date + 1 : date
      close_mod = close_m % 1440
      close_utc = Omni::Shift.safe_local_to_utc(zone, end_date, close_mod / 60, close_mod % 60, 0, pick: :last)
      [open_utc, close_utc]
    end
  end
end
