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

    def can_connect?(kind, target_account_id = account_id)
      limit = limit_for(kind)
      return true if limit.nil?

      Omni::ChannelConfig.where(account_id: target_account_id, channel_kind: kind.to_s).count < limit
    end
  end
end
