# frozen_string_literal: true

module Omni
  class License < ApplicationRecord
    self.table_name = 'omni.licenses'

    DEFAULT_CHANNEL_LIMITS = {
      'messenger' => 4,
      'facebook_comments' => 4,
      'instagram_dm' => 3,
      'instagram_comments' => 3,
      'whatsapp_cloud' => 3,
      'webchat' => 4,
      'email' => nil
    }.freeze

    belongs_to :account, class_name: '::Account'

    validates :account_id, uniqueness: true

    def self.for_account(account_id)
      find_by(account_id: account_id) || new(
        account_id: account_id,
        plan_name: 'self_hosted',
        seats_limit: 25,
        monthly_conversation_limit: 50_000,
        channel_limits: DEFAULT_CHANNEL_LIMITS.dup
      )
    end

    # Counted again under the workspace lock: two requests at once must not pass one free place.
    # Call inside a transaction; yields the message when there is no room.
    def self.hold_channel_limit!(account_id)
      license = for_account(account_id)
      return unless license.max_channels

      ::Account.lock('FOR NO KEY UPDATE').find(account_id)
      yield license.channels_full_message if license.channels_full?
    end

    def resolved_channel_limits
      DEFAULT_CHANNEL_LIMITS.merge((channel_limits || {}).transform_keys(&:to_s))
    end

    def limit_for(kind)
      resolved_channel_limits[kind.to_s]&.to_i
    end

    def channel_usage_summary(target_account_id = account_id)
      counts = Omni::ChannelConfig.where(account_id: target_account_id).group(:channel_kind).count
      Omni::ChannelConfig::KINDS.each_with_object({}) do |kind, summary|
        used = counts.fetch(kind, 0)
        limit = limit_for(kind)
        summary[kind] = {
          used: used,
          limit: limit,
          limited: !limit.nil? && used >= limit
        }
      end
    end

    # The owner's limits (NULL: none). A subscription's end only warns, it never suspends.
    WARN_DAYS = 14

    def channels_full?
      max_channels.present? && Omni::ChannelConfig.where(account_id: account_id).count >= max_channels
    end

    def channels_full_message
      "Channels limit reached (#{max_channels}/#{max_channels})"
    end

    # `waiting` adds the invitations that are still open, so an Admin cannot promise more seats than there are.
    def users_full?(waiting: 0)
      max_users.present? && Omni::WorkspaceMembership.active.where(account_id: account_id).count + waiting >= max_users
    end

    def ends_on(zone)
      expires_at&.in_time_zone(zone)&.to_date
    end

    # What the workspace's Admins are told from 14 days before the end on.
    def ending_notice(zone)
      date = ends_on(zone)
      return unless date

      days = (date - Time.current.in_time_zone(zone).to_date).to_i
      { ends_on: date.iso8601, days_left: days } if days <= WARN_DAYS
    end

    def can_connect?(kind, target_account_id = account_id)
      limit = limit_for(kind)
      return true if limit.nil?

      Omni::ChannelConfig.where(account_id: target_account_id, channel_kind: kind.to_s).count < limit
    end
  end
end
