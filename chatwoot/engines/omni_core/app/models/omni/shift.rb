# frozen_string_literal: true

module Omni
  class Shift < ApplicationRecord
    self.table_name = 'omni.shifts'

    TIME_REGEX = /\A([01]\d|2[0-3]):([0-5]\d)\z/

    belongs_to :account, class_name: '::Account'
    has_many :shift_schedules, class_name: 'Omni::ShiftSchedule', dependent: :destroy

    validates :name, presence: true, length: { maximum: 120 },
                     uniqueness: { scope: :account_id, case_sensitive: false }
    validates :timezone, presence: true
    validates :start_time, presence: true, format: { with: TIME_REGEX }
    validates :end_time, presence: true, format: { with: TIME_REGEX }
    validates :break_allowance_min, numericality: {
      only_integer: true, greater_than_or_equal_to: 0, less_than_or_equal_to: 720
    }
    validate :validate_timezone
    validate :validate_times_differ
    validate :validate_days_of_week

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, -> { where(active: true) }

    def start_minutes
      hh, mm = start_time.to_s.split(':').map(&:to_i)
      (hh * 60) + mm
    end

    def end_minutes
      hh, mm = end_time.to_s.split(':').map(&:to_i)
      (hh * 60) + mm
    end

    def overnight?
      end_minutes < start_minutes
    end

    def applies_to_wday?(wday)
      Array(days_of_week).map(&:to_i).include?(wday)
    end

    before_validation :assign_default_timezone, on: :create

    # Returns [utc_start, utc_end] for a shift starting on `local_date` in the shift's IANA timezone,
    # safely handling overnight shifts (end_time < start_time) and DST transitions (PeriodNotFound / AmbiguousTime).
    def window_for_date(local_date)
      tz = TZInfo::Timezone.get(timezone.presence || Omni::WorkingHours.default_timezone)
      sh, sm = start_time.split(':').map(&:to_i)
      eh, em = end_time.split(':').map(&:to_i)

      end_date = overnight? ? local_date + 1.day : local_date
      [
        self.class.safe_local_to_utc(tz, local_date, sh, sm, 0, pick: :first),
        self.class.safe_local_to_utc(tz, end_date, eh, em, 0, pick: :last)
      ]
    end

    # Shared DST-safe local wall-clock to UTC converter (G1):
    # - AmbiguousTime (fall-back repeated hour): `pick: :first` returns the earlier UTC instant
    #   (for range/window starts), `pick: :last` returns the later UTC instant (for range/window ends).
    # - PeriodNotFound (spring-forward skipped hour): returns the first UTC instant that exists
    #   after the gap (the transition moment itself).
    def self.safe_local_to_utc(zone, local_date, hour, minute, second = 0, pick: :first)
      local_wall = Time.utc(local_date.year, local_date.month, local_date.day, hour, minute, second)
      zone.local_to_utc(local_wall) { |periods| pick == :last ? periods.last : periods.first }
    rescue TZInfo::PeriodNotFound
      transition = zone.transitions_up_to(local_wall + 1.day, local_wall - 1.day).find do |tr|
        tr.local_end_at.to_time.utc <= local_wall && tr.local_start_at.to_time.utc > local_wall
      end
      return transition.at.to_time.utc if transition

      zone.local_to_utc(local_wall + 1.hour, &:first)
    end

    private

    def assign_default_timezone
      self.timezone = Omni::WorkingHours.default_timezone if timezone.blank?
    end

    def validate_timezone
      return if timezone.blank?

      TZInfo::Timezone.get(timezone)
    rescue TZInfo::InvalidTimezoneIdentifier
      errors.add(:timezone, 'must be a valid IANA timezone identifier')
    end

    def validate_times_differ
      return unless start_time.present? && end_time.present?

      errors.add(:end_time, 'must differ from start_time') if start_time == end_time
    end

    def validate_days_of_week
      coerced = Array(days_of_week).map { |day| coerce_weekday(day) }
      if coerced.empty? || coerced.any?(&:nil?)
        errors.add(:days_of_week, 'must be a non-empty array of weekday integers (0..6)')
      else
        self.days_of_week = coerced.uniq.sort
      end
    end

    def coerce_weekday(value)
      return value if value.is_a?(Integer) && value.between?(0, 6)
      return value.to_i if value.is_a?(String) && value.match?(/\A[0-6]\z/)

      nil
    end
  end
end
