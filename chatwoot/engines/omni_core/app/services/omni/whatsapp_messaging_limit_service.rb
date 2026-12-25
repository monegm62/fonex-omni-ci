# frozen_string_literal: true

module Omni
  # Returns the WhatsApp business portfolio messaging limit and 24-hour template
  # send count. Refreshes Meta health only when stale (> 15 min) and falls back
  # to stored health data on provider failures so the endpoint never returns 500.
  class WhatsappMessagingLimitService
    STALE_AFTER = 15.minutes
    TIER_LIMITS = {
      'TIER_50' => 50,
      'TIER_250' => 250,
      'TIER_1K' => 1_000,
      'TIER_2K' => 2_000,
      'TIER_10K' => 10_000,
      'TIER_100K' => 100_000,
      'TIER_UNLIMITED' => nil
    }.freeze

    def initialize(account:, channel_config:)
      @account = account
      @channel_config = channel_config
      @channel = channel_config.inbox.channel
    end

    def call
      refresh_if_stale!
      health = (@channel.phone_number_health || {}).stringify_keys
      tier, limit = resolve_tier(health['messaging_limit_tier'])
      {
        scope: 'portfolio',
        tier: tier,
        unique_contacts_per_24h: limit,
        template_sent_24h: count_portfolio_template_sends_24h(health['business_portfolio_id']),
        quality_rating: health['quality_rating'].presence,
        checked_at: @channel.phone_number_health_checked_at&.iso8601
      }
    end

    private

    def refresh_if_stale!
      checked_at = @channel.phone_number_health_checked_at
      return if checked_at.present? && checked_at >= STALE_AFTER.ago

      Whatsapp::HealthService.new(@channel).sync_health_status!
      @channel.reload
    rescue StandardError => e
      Rails.logger.warn(
        "[Omni::WhatsappMessagingLimitService] health refresh failed channel_config_id=#{@channel_config.id} error=#{e.class}"
      )
      @channel.reload
    end

    def resolve_tier(raw_tier)
      normalized = raw_tier.to_s.strip.upcase
      return [nil, nil] if normalized.empty? || !TIER_LIMITS.key?(normalized)

      [normalized, TIER_LIMITS[normalized]]
    end

    def count_portfolio_template_sends_24h(portfolio_id)
      since = 24.hours.ago
      inbox_ids = portfolio_inbox_ids(portfolio_id)
      campaign_ids = Omni::Campaign.for_account(@account.id).where(inbox_id: inbox_ids).select(:id)

      recipients = Omni::CampaignRecipient.for_account(@account.id).where(campaign_id: campaign_ids, sent_at: since..)
      identity = Arel.sql('COALESCE(phone_hmac, bsuid_hmac)')
      campaign_count = recipients.distinct.count(identity)

      # A person reached both by a campaign and by an Inbox template counts once.
      direct = direct_template_identities(inbox_ids, since)
      both = direct.empty? ? 0 : recipients.where('COALESCE(phone_hmac, bsuid_hmac) IN (?)', direct).distinct.count(identity)
      campaign_count + direct.size - both
    end

    def direct_template_identities(inbox_ids, since)
      # Exclude campaign reply context messages inserted later so they are never double-counted.
      # Message stores content_attributes with coder: JSON, which can be double-encoded in Postgres.
      ::Message.where(account_id: @account.id, inbox_id: inbox_ids, message_type: :template, created_at: since..)
               .where("NULLIF(messages.content_attributes #>> '{}', '')::jsonb ->> 'campaign_id' IS NULL")
               .left_joins(conversation: %i[contact contact_inbox])
               .reorder(nil).distinct
               .pluck('contact_inboxes.source_id', 'contacts.phone_number')
               .filter_map { |source_id, phone| person_identity(source_id.to_s, phone) }.uniq
    end

    def person_identity(source_id, contact_phone)
      return Omni::PhoneHmac.for_phone(source_id) unless source_id.empty? || source_id.match?(RegexHelper::WHATSAPP_BSUID_REGEX)

      Omni::PhoneHmac.for_phone(contact_phone) || Omni::PhoneHmac.for_bsuid(source_id)
    end

    def portfolio_inbox_ids(portfolio_id)
      return [@channel_config.inbox_id] if portfolio_id.blank?

      ids = ::Channel::Whatsapp.where(account_id: @account.id, provider: 'whatsapp_cloud')
                               .where("phone_number_health->>'business_portfolio_id' = ?", portfolio_id.to_s)
                               .joins(:inbox).pluck('inboxes.id')
      ids.presence || [@channel_config.inbox_id]
    end
  end
end
