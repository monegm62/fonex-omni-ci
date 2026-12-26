# frozen_string_literal: true

module Omni
  # Phase 11 B3 + review fixes F1–F3: evaluates channel health (ok / silent / disconnected)
  # purely from existing DB state — NEVER calls Meta or external providers.
  # - Disabled channel (enabled == false): never faults and never alerts (F3).
  # - Disconnected: connection_status == 'disconnected' or token_alerted == 'true'.
  #   When token_alerted == 'true', WhatsappTokenAlert already wrote `whatsapp.token_invalid`,
  #   so the sweep updates health_status without emitting a duplicate bell alert (F3).
  # - Silent: enabled, NOT new (has last_inbound_at), workspace is currently open,
  #   open working-hours time since last_inbound_at >= silence_threshold_min (F2), and
  #   channel had traffic at this local hour on >= max(3, ceil(30% of comparable open days))
  #   distinct days in the last 14 days using UTC->local AT TIME ZONE conversion (F1, F2).
  class ChannelHealthEvaluator
    DEFAULT_SILENCE_MIN = 60
    HISTORICAL_LOOKBACK_DAYS = 14
    MIN_ACTIVE_DAYS = 3
    MIN_ACTIVE_DAY_RATIO = 0.30

    def self.sweep_all!(now: Time.current)
      new(now: now).sweep_all!
    end

    # The mark Chatwoot sets after Meta refused a Messenger or Instagram token; a new token clears it.
    def self.meta_token_refused?(channel)
      (channel.is_a?(::Channel::FacebookPage) || channel.is_a?(::Channel::Instagram)) && channel.reauthorization_required?
    end

    def initialize(now: Time.current)
      @now = now
    end

    def sweep_all!
      alerted = 0
      Omni::ChannelConfig.includes(:account, inbox: :channel).find_each do |config|
        alerted += 1 if evaluate_and_persist!(config)
      rescue StandardError => e
        Rails.logger.warn("[ChannelHealthEvaluator] sweep failed for channel_config=#{config.id}: #{e.class}")
      end
      alerted
    end

    def evaluate_status(config)
      return 'ok' unless config.enabled?
      return 'disconnected' if disconnected?(config)
      return 'ok' if config.last_inbound_at.nil?

      threshold_min = (config.silence_threshold_min.presence || DEFAULT_SILENCE_MIN).to_i
      return 'ok' if (@now - config.last_inbound_at) < threshold_min.minutes
      return 'ok' unless Omni::WorkingHours.open_at?(@now, account: config.account, inbox: config.inbox)

      open_sec = Omni::WorkingHours.open_seconds_between(config.last_inbound_at, @now, account: config.account, inbox: config.inbox)
      return 'ok' if open_sec < threshold_min * 60
      return 'ok' unless normally_active_at_this_hour?(config)

      'silent'
    end

    def evaluate_and_persist!(config)
      new_status = evaluate_status(config)
      if new_status == 'ok'
        reset_ok_status!(config)
        return false
      end

      if new_status == 'disconnected' && token_alerted?(config)
        mark_token_disconnected_without_duplicate_alert!(config)
        return false
      end

      return false if config.health_status == new_status && config.health_alerted_status == new_status

      record_health_alert!(config, new_status)
    end

    def serialize_for_account(account)
      Omni::ChannelConfig.for_account(account.id).includes(:account, inbox: :channel).order(:id).map do |config|
        {
          id: config.id, inbox_id: config.inbox_id, name: config.inbox&.name.to_s,
          channel_kind: config.channel_kind, connection_status: config.connection_status,
          status: evaluate_status(config), enabled: config.enabled?,
          last_inbound_at: config.last_inbound_at&.iso8601, edit_path: "/setup/channels/#{config.id}/edit"
        }
      end
    end

    private

    def reset_ok_status!(config)
      return unless config.health_status != 'ok' || config.health_alerted_status.present?

      config.update_columns(health_status: 'ok', health_alerted_status: nil)
    end

    def mark_token_disconnected_without_duplicate_alert!(config)
      return unless config.health_status != 'disconnected' || config.health_alerted_status != 'disconnected'

      config.update_columns(health_status: 'disconnected', health_alerted_status: 'disconnected')
    end

    def record_health_alert!(config, new_status)
      updated = Omni::ChannelConfig
                .where(id: config.id)
                .where('health_alerted_status IS DISTINCT FROM ?', new_status)
                .update_all(health_status: new_status, health_alerted_status: new_status, health_alerted_at: @now)
      return false unless updated == 1

      Omni::AuditLog.record!(
        action: "channel.health_#{new_status}", account_id: config.account_id,
        target_type: 'Omni::ChannelConfig', target_id: config.id,
        metadata: { channel: config.inbox&.name.to_s, channel_kind: config.channel_kind, status: new_status, severity: 'warning' }
      )
      true
    end

    def disconnected?(config)
      config.connection_status == 'disconnected' || token_alerted?(config) || self.class.meta_token_refused?(config.inbox&.channel)
    end

    def token_alerted?(config)
      channel = config.inbox&.channel
      return false unless channel.respond_to?(:provider_config) && channel.provider_config.is_a?(Hash)

      channel.provider_config[Omni::WhatsappTokenAlert::KEY].to_s == 'true'
    end

    def workspace_timezone(config)
      Omni::WorkspaceSetting.find_by(account_id: config.account_id)&.timezone.presence || Omni::WorkingHours.default_timezone
    end

    def normally_active_at_this_hour?(config)
      tz_name = workspace_timezone(config)
      tz = TZInfo::Timezone.get(tz_name)
      local_now = tz.to_local(@now.utc)
      comparable_days = count_comparable_open_days(config, tz, local_now.to_date, local_now.hour)
      return false if comparable_days < MIN_ACTIVE_DAYS

      required_days = [MIN_ACTIVE_DAYS, (comparable_days * MIN_ACTIVE_DAY_RATIO).ceil].max
      count_active_distinct_days(config, tz_name, local_now.hour, local_now.to_date) >= required_days
    rescue TZInfo::InvalidTimezoneIdentifier
      false
    end

    def count_comparable_open_days(config, zone, today_local, local_hour)
      (1..HISTORICAL_LOOKBACK_DAYS).count do |days_ago|
        day = today_local - days_ago
        probe = Omni::Shift.safe_local_to_utc(zone, day, local_hour, 30, 0, pick: :first)
        Omni::WorkingHours.open_at?(probe, account: config.account, inbox: config.inbox)
      end
    end

    # F1: messages.created_at is `timestamp without time zone` stored in UTC.
    def count_active_distinct_days(config, tz_name, local_hour, today_local)
      since = @now - (HISTORICAL_LOOKBACK_DAYS + 1).days
      local_ts = ActiveRecord::Base.sanitize_sql_array(
        ["(messages.created_at AT TIME ZONE 'UTC') AT TIME ZONE ?", tz_name]
      )
      ::Message
        .where(account_id: config.account_id, inbox_id: config.inbox_id, message_type: :incoming)
        .where('messages.created_at >= ?', since)
        .where("EXTRACT(HOUR FROM (#{local_ts})) = ?", local_hour)
        .where("DATE(#{local_ts}) < ?", today_local)
        .distinct
        .count(Arel.sql("DATE(#{local_ts})"))
    end
  end
end
