# frozen_string_literal: true

module Omni
  # Campaign defaults, bounds validations, and resolved settings for WorkspaceSetting.
  module WorkspaceCampaignSettingsConcern
    extend ActiveSupport::Concern

    DEFAULT_CAMPAIGN_MAX_PER_SECOND = 20
    DEFAULT_CAMPAIGN_STOP_KEYWORDS = %w[STOP UNSUBSCRIBE إلغاء الغاء إيقاف ايقاف stop].freeze
    DEFAULT_CAMPAIGN_REPLY_ATTRIBUTION_HOURS = 72
    DEFAULT_CAMPAIGN_RETENTION_DAYS = 30
    DEFAULT_CAMPAIGN_DEFAULT_COUNTRY = 'EG'
    DEFAULT_CAMPAIGN_FREQUENCY_CAP = 2
    DEFAULT_CAMPAIGN_FREQUENCY_CAP_DAYS = 7

    included do
      validates :campaign_max_per_second, numericality: { only_integer: true, greater_than_or_equal_to: 1,
                                                          less_than_or_equal_to: 80 },
                                          if: -> { has_attribute?(:campaign_max_per_second) }
      validates :campaign_reply_attribution_hours, numericality: { only_integer: true, greater_than_or_equal_to: 1 },
                                                   if: -> { has_attribute?(:campaign_reply_attribution_hours) }
      validates :campaign_retention_days, numericality: { only_integer: true, greater_than_or_equal_to: 1 },
                                          if: -> { has_attribute?(:campaign_retention_days) }
      validates :campaign_frequency_cap, numericality: { only_integer: true, greater_than_or_equal_to: 0 },
                                         if: -> { has_attribute?(:campaign_frequency_cap) }
      validates :campaign_frequency_cap_days, numericality: { only_integer: true, greater_than_or_equal_to: 1 },
                                              if: -> { has_attribute?(:campaign_frequency_cap_days) }
      validates :campaign_default_country, format: { with: /\A[A-Z]{2}\z/ },
                                           if: -> { has_attribute?(:campaign_default_country) }
    end

    def resolved_campaign_settings
      default_country = if has_attribute?(:campaign_default_country)
                          campaign_default_country.presence || DEFAULT_CAMPAIGN_DEFAULT_COUNTRY
                        else
                          DEFAULT_CAMPAIGN_DEFAULT_COUNTRY
                        end
      {
        max_per_second: threshold_value(:campaign_max_per_second, DEFAULT_CAMPAIGN_MAX_PER_SECOND),
        stop_keywords: resolved_campaign_stop_keywords,
        reply_attribution_hours: threshold_value(:campaign_reply_attribution_hours, DEFAULT_CAMPAIGN_REPLY_ATTRIBUTION_HOURS),
        retention_days: threshold_value(:campaign_retention_days, DEFAULT_CAMPAIGN_RETENTION_DAYS),
        default_country: default_country,
        require_consent: has_attribute?(:campaign_require_consent) ? self[:campaign_require_consent] != false : true,
        frequency_cap: threshold_value(:campaign_frequency_cap, DEFAULT_CAMPAIGN_FREQUENCY_CAP),
        frequency_cap_days: threshold_value(:campaign_frequency_cap_days, DEFAULT_CAMPAIGN_FREQUENCY_CAP_DAYS)
      }
    end

    def resolved_campaign_stop_keywords
      return DEFAULT_CAMPAIGN_STOP_KEYWORDS unless has_attribute?(:campaign_stop_keywords)

      list = Array(self[:campaign_stop_keywords]).map(&:to_s).compact_blank
      list.empty? ? DEFAULT_CAMPAIGN_STOP_KEYWORDS : list
    end
  end
end
