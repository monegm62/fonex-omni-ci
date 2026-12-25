# frozen_string_literal: true

module Omni
  # Single source of truth for "are we open now?" across out-of-hours replies,
  # FlowEvents `out_of_working_hours`, new report operational flags, and handover
  # timeout sweeps (Phase 11 P11.3).
  #
  # Precedence: workgroup hours -> workspace hours -> legacy inbox working_hours
  # (only when enabled) -> always open (true). Always evaluates in the workspace
  # IANA timezone via TZInfo (never server local time) and supports closed days
  # (null), overnight windows (close < open), and DST changes (e.g. Africa/Cairo).
  class WorkingHours
    include Omni::WorkingHoursIntervalMath

    DAYS = %w[sun mon tue wed thu fri sat].freeze
    # 24:00 is a closing time only: the end of the day.
    TIME_REGEX = /\A(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)\z/

    class ValidationError < StandardError; end

    def self.default_timezone
      ENV.fetch('OMNI_DEFAULT_TIMEZONE', 'Africa/Cairo').presence || 'Africa/Cairo'
    end

    def self.open_at?(time = Time.current, account:, inbox: nil, workgroup: nil)
      new(account: account, inbox: inbox, workgroup: workgroup).open_at?(time)
    end

    # F2: counts only open working-hours seconds between `from_time` and `to_time`.
    def self.open_seconds_between(from_time, to_time, account:, inbox: nil, workgroup: nil, max_days: 14)
      new(account: account, inbox: inbox, workgroup: workgroup).open_seconds_between(from_time, to_time, max_days: max_days)
    end

    # nil without Omni hours (callers then behave as before them), otherwise open or not.
    def self.state_at(time = Time.current, account:, inbox: nil, workgroup: nil)
      return nil unless configured?(account: account, workgroup: workgroup)

      open_at?(time, account: account, inbox: inbox, workgroup: workgroup)
    end

    # Has anyone set Omni hours here? Without them nothing about replies changes.
    def self.configured?(account:, workgroup: nil)
      effective_source(account: account, workgroup: workgroup) != 'always_open'
    end

    def self.configured_for?(conversation)
      configured?(account: conversation.account, workgroup: Omni::RoutingRule.workgroup_for(conversation))
    end

    def self.effective_source(account:, workgroup: nil)
      return 'workgroup' if workgroup&.work_availability.present?

      setting = Omni::WorkspaceSetting.find_by(account_id: account.id)
      return 'workspace' if setting&.work_availability.present?

      'always_open'
    end

    def self.validate_and_normalize!(raw)
      return nil if raw.nil?
      raise ValidationError, 'work_availability must be an object' unless raw.is_a?(Hash)

      data = raw.deep_stringify_keys
      mode = data['mode'].to_s
      raise ValidationError, "mode must be 'same' or 'different'" unless %w[same different].include?(mode)

      days = normalize_days!(mode, data)
      { 'mode' => mode, 'days' => days }
    end

    def self.normalize_days!(mode, data)
      raw_days = data['days']
      if mode == 'same' && raw_days.blank? && data['open'].present? && data['close'].present?
        window = validate_window!('all', data['open'], data['close'])
        return DAYS.index_with { window }
      end
      raise ValidationError, 'days must be an object' unless raw_days.is_a?(Hash)
      if mode == 'different' && raw_days.keys.map(&:to_s).sort != DAYS.sort
        raise ValidationError, "days must have exactly the keys #{DAYS.join(', ')}"
      end

      DAYS.index_with { |day| validate_day_entry!(day, raw_days[day]) }
    end

    def self.validate_day_entry!(day, entry)
      return nil if entry.nil?
      raise ValidationError, "#{day} must be null or { open, close }" unless entry.is_a?(Hash)

      h = entry.stringify_keys
      validate_window!(day, h['open'], h['close'])
    end

    def self.validate_window!(label, open_str, close_str)
      open_s = open_str.to_s.strip
      close_s = close_str.to_s.strip
      unless TIME_REGEX.match?(open_s) && TIME_REGEX.match?(close_s)
        raise ValidationError, "#{label} open and close must use HH:MM (24-hour)"
      end
      raise ValidationError, "#{label} cannot open at 24:00" if open_s == '24:00'
      raise ValidationError, "#{label} open and close cannot be equal" if open_s == close_s

      { 'open' => open_s, 'close' => close_s }
    end

    def initialize(account:, inbox: nil, workgroup: nil)
      @account = account
      @inbox = inbox
      @workgroup = workgroup
    end

    def open_at?(time)
      schedule = active_schedule
      return open_in_schedule?(schedule, time, timezone_name) if schedule
      return open_in_legacy_inbox?(time) if @inbox&.working_hours_enabled?

      true
    end

    private

    def active_schedule
      return @workgroup.work_availability if @workgroup&.work_availability.present?

      setting&.work_availability.presence
    end

    def setting
      @setting ||= Omni::WorkspaceSetting.find_by(account_id: @account.id)
    end

    def timezone_name
      setting&.timezone.presence || @inbox&.timezone.presence || self.class.default_timezone
    end

    def open_in_schedule?(schedule, time, tz_name)
      data = schedule.deep_stringify_keys
      days = data['days']
      if !days.is_a?(Hash) && data['mode'].to_s == 'same' && data['open'].present? && data['close'].present?
        window = { 'open' => data['open'].to_s, 'close' => data['close'].to_s }
        days = DAYS.index_with { window }
      end
      return true unless days.is_a?(Hash)

      local = TZInfo::Timezone.get(tz_name).to_local(time.utc)
      minute = (local.hour * 60) + local.min
      today_idx = local.wday
      prev_idx = (today_idx - 1) % 7

      window_covers_today?(days[DAYS[today_idx]], minute) ||
        window_spills_from_yesterday?(days[DAYS[prev_idx]], minute)
    rescue TZInfo::InvalidTimezoneIdentifier
      true
    end

    def window_covers_today?(window, minute)
      return false unless window.is_a?(Hash)

      open_m = to_minutes(window['open'])
      close_m = to_minutes(window['close'])
      return false unless open_m && close_m

      open_m < close_m ? (minute >= open_m && minute < close_m) : (minute >= open_m)
    end

    def window_spills_from_yesterday?(prev_window, minute)
      return false unless prev_window.is_a?(Hash)

      open_m = to_minutes(prev_window['open'])
      close_m = to_minutes(prev_window['close'])
      return false unless open_m && close_m

      close_m < open_m && minute < close_m
    end

    def open_in_legacy_inbox?(time)
      tz_name = @inbox.timezone.presence || timezone_name
      local = TZInfo::Timezone.get(tz_name).to_local(time.utc)
      wh = @inbox.working_hours.find_by(day_of_week: local.wday)
      return false unless wh
      return true if wh.open_all_day?
      return false if wh.closed_all_day?

      minute = (local.hour * 60) + local.min
      open_m = (wh.open_hour.to_i * 60) + wh.open_minutes.to_i
      close_m = (wh.close_hour.to_i * 60) + wh.close_minutes.to_i
      open_m < close_m ? (minute >= open_m && minute < close_m) : (minute >= open_m)
    rescue TZInfo::InvalidTimezoneIdentifier
      true
    end

    def to_minutes(hhmm)
      return nil unless TIME_REGEX.match?(hhmm.to_s)

      hours, minutes = hhmm.to_s.split(':').map(&:to_i)
      (hours * 60) + minutes
    end
  end
end
