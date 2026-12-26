# frozen_string_literal: true

module Omni
  # Mixed into CampaignSendGate: stores a restriction without ever shortening a running one.
  module CampaignRestrictionRecords
    private

    def record!(config, reason, until_time)
      return record_utility!(config, until_time) if reason == 'utility_restricted'

      now = Time.current
      wait = Omni::CampaignSendGate::RESTRICTION_WAITS.fetch(reason)
      ends = until_time || (now + wait if wait)
      running = config.restriction_reason && (config.restricted_until.nil? || config.restricted_until.future?)
      return if running && !supersedes?(config, reason, until_time, ends)

      config.update!(restriction_reason: reason, restricted_at: now, restricted_until: ends)
    end

    def record_utility!(config, ends)
      current = config.utility_restricted_until
      running = config.utility_restricted_at && (current.nil? || current.future?)
      return if running && !(ends && (current.nil? || ends > current))

      config.update!(utility_restricted_at: Time.current, utility_restricted_until: ends)
    end

    # Against a running restriction. A date from Meta wins over no end, no end never erases a date of the
    # same kind, and of two dates the later one stays.
    def supersedes?(config, reason, until_time, ends)
      current = config.restricted_until
      return until_time.present? && reason == config.restriction_reason if current.nil?
      # An account restriction with no end outlasts our own wait for a spam or billing error.
      return reason != config.restriction_reason if ends.nil?

      ends > current
    end

    # What an admin's confirmation would clear. Never before Meta's own end; a disabled account needs it
    # (or REINSTATE) after that end too.
    def open_ended_changes(config)
      changes = {}
      if config.restriction_reason == 'account_restricted' && !config.restricted_until&.future?
        changes.merge!(restriction_reason: nil, restricted_at: nil, restricted_until: nil)
      end
      changes[:utility_restricted_at] = nil if config.utility_restricted_at && config.utility_restricted_until.nil?
      changes
    end

    # false: nothing to clear.
    def lift_open_ended!(config)
      changes = open_ended_changes(config)
      return false if changes.empty?

      connected = config.connection_status == 'warning' || changes.key?(:restriction_reason)
      config.update!(connected ? changes.merge(connection_status: 'connected') : changes)
    end
  end
end
