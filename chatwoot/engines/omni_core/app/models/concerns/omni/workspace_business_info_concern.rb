# frozen_string_literal: true

module Omni
  # Business profile, logo attachment, and working-hours helpers included in
  # Omni::WorkspaceSetting (Phase 11 P11.3).
  module WorkspaceBusinessInfoConcern
    extend ActiveSupport::Concern

    # Field => longest value kept.
    BUSINESS_PROFILE_LIMITS = {
      'business_name' => 120, 'website' => 255, 'phone' => 32, 'phone_country' => 8, 'country' => 64,
      'address' => 500, 'instagram' => 255, 'facebook' => 255, 'x_twitter' => 255, 'whatsapp' => 32
    }.freeze
    BUSINESS_PROFILE_KEYS = BUSINESS_PROFILE_LIMITS.keys.freeze

    QUIET_HOURS_COLUMNS = %w[timezone quiet_hours_enabled quiet_hours_from quiet_hours_to].freeze

    class InvalidProfile < StandardError; end

    # The known fields of a submitted profile, trimmed and without null bytes; blank clears one.
    def self.clean_profile!(raw)
      raise InvalidProfile, 'business_profile must be an object' unless raw.is_a?(Hash)

      raw.stringify_keys.slice(*BUSINESS_PROFILE_KEYS).to_h { |key, value| [key, clean_field!(key, value)] }
    end

    def self.clean_field!(key, value)
      raise InvalidProfile, "#{key} must be text" unless value.nil? || value.is_a?(String)

      text = value.to_s.scrub.delete("\0").strip.presence
      limit = BUSINESS_PROFILE_LIMITS.fetch(key)
      raise InvalidProfile, "#{key} is longer than #{limit} characters" if text && text.length > limit
      raise InvalidProfile, 'website must be a valid http or https URL' if key == 'website' && text && !web_url?(text)

      text
    end

    def self.web_url?(text)
      url = URI.parse(text)
      url.is_a?(URI::HTTP) && url.host.present?
    rescue URI::InvalidURIError
      false
    end

    included do
      # New hours or time zone move the due time of running SLA clocks.
      after_commit -> { Omni::SlaHoursChangedJob.perform_later(account_id) if sla_enabled },
                   on: :update, if: -> { saved_change_to_timezone? || saved_change_to_work_availability? }

      after_commit -> { Omni::QuietHoursChangedJob.perform_later(account_id) },
                   on: :update, if: -> { saved_changes.keys.intersect?(QUIET_HOURS_COLUMNS) }

      has_one_attached :business_logo

      validate :validate_quiet_hours, if: -> { has_attribute?(:quiet_hours_from) }
    end

    def resolved_quiet_hours
      { enabled: quiet_hours_enabled == true, from: quiet_hours_from, to: quiet_hours_to }
    end

    def resolved_business_profile
      stored = has_attribute?(:business_profile) && business_profile.is_a?(Hash) ? business_profile : {}
      BUSINESS_PROFILE_KEYS.index_with { |key| stored[key] }
    end

    def resolved_work_availability
      has_attribute?(:work_availability) ? work_availability : nil
    end

    private

    # The day goes on after 24:00, so quiet hours end at 00:00 instead.
    def validate_quiet_hours
      window = Omni::WorkingHours.validate_window!('quiet hours', quiet_hours_from, quiet_hours_to)
      errors.add(:quiet_hours_to, 'must be HH:MM (24-hour)') if window['close'] == '24:00'
    rescue Omni::WorkingHours::ValidationError => e
      errors.add(:quiet_hours_from, e.message)
    end
  end
end
