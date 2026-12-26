# frozen_string_literal: true

module Omni
  # The rolling 24-hour unique-recipient budget of a whole Meta business portfolio (every number sharing
  # business_portfolio_id, in any workspace; only the total is ever used). Unknown tiers fall back to 250. An unknown
  # portfolio is counted by business account instead. The count lives in a Redis sorted set (person => time of the
  # send) shared by all campaigns; a place is added before it is counted, so two campaigns cannot overshoot.
  # The set is filled from the database once. After that only what is new since the last look is added, at most
  # once a minute: templates sent from the inbox never take a place here themselves.
  class CampaignPortfolioBudget
    FALLBACK_LIMIT = 250
    WINDOW = 24.hours
    SEED_EVERY = 60
    # A row is saved a moment after its time. One that nobody answered is marked by the watchdog minutes later.
    OVERLAP = 1.minute
    LATE_MARK = 10.minutes
    COUNTED_STATUSES = %w[sent delivered read held unknown].freeze
    TIER_LIMITS = {
      'TIER_50' => 50,
      'TIER_250' => 250,
      'TIER_1K' => 1_000,
      'TIER_2K' => 2_000,
      'TIER_10K' => 10_000,
      'TIER_100K' => 100_000,
      'TIER_UNLIMITED' => nil
    }.freeze

    include Omni::CampaignPortfolioNumbers

    Snapshot = Struct.new(:portfolio_id, :tier, :limit, :used, :remaining, :fallback_used, keyword_init: true) do
      def exhausted?
        !limit.nil? && remaining <= 0
      end
    end

    def self.for_channel(account_id:, channel_config:)
      new(account_id: account_id, channel_config: channel_config).snapshot
    end

    def initialize(account_id:, channel_config:)
      @account_id = account_id
      @channel_config = channel_config
      @channel = channel_config.inbox.channel
      health = (@channel.phone_number_health || {}).stringify_keys
      @waba_id = @channel.provider_config['business_account_id'].to_s.presence
      @portfolio_id = health['business_portfolio_id'].presence || sibling_portfolio_id
      @tier, @limit, @fallback = resolve_tier(health['messaging_limit_tier'])
      @added = Set.new
    end

    def snapshot
      seed!
      used = ::Redis::Alfred.with { |conn| trimmed_count(conn) }
      remaining = @limit.nil? ? Float::INFINITY : [@limit - used, 0].max
      Snapshot.new(
        portfolio_id: @portfolio_id, tier: @tier, limit: @limit,
        used: used, remaining: remaining, fallback_used: @fallback
      )
    end

    def fallback_used?
      @fallback
    end

    # Adds what the database knows and the set does not, keeping newer reservations.
    def seed!
      return self if @seeded || @limit.nil?

      @seeded = true
      now = Time.current
      last = seeded_at
      return self if last && now - last < SEED_EVERY

      identities = sent_identities(last) # the database work is done before a Redis connection is taken
      ::Redis::Alfred.with do |conn|
        carry_over(conn) unless last
        identities.each_slice(1000) do |slice|
          conn.zadd(redis_key, slice.map { |identity, time| [time.to_f, identity] }, gt: true) # a later message counts from its own time
        end
        conn.expire(redis_key, WINDOW.to_i)
      end
      ::Redis::Alfred.set(seeded_key, now.to_f, ex: WINDOW)
      self
    end

    # Takes a place for this person. false: the limit is reached and nothing may be sent to them.
    def reserve(identity)
      seed!
      return true if @limit.nil?

      ::Redis::Alfred.with do |conn|
        count = trimmed_count(conn)
        known = conn.zscore(redis_key, identity)
        next false if !known && count >= @limit

        conn.zadd(redis_key, Time.current.to_f, identity)
        conn.expire(redis_key, WINDOW.to_i)
        next true if known

        @added.add(identity)
        next true if conn.zcard(redis_key) <= @limit

        release(identity)
        false
      end
    end

    # Gives back a place this object added, for a message that certainly was not sent.
    def release(identity)
      return unless @added.delete?(identity)

      ::Redis::Alfred.with { |conn| conn.zrem(redis_key, identity) }
    end

    private

    # Per business account, so a number that has just learned its portfolio seeds and carries over at once.
    def seeded_key = "#{redis_key}:seeded_at:#{@waba_id}"

    # nil: the whole day is read. Without the set the mark says nothing.
    def seeded_at
      ::Redis::Alfred.with { |conn| conn.exists?(redis_key) && conn.get(seeded_key) }.presence&.then { |at| Time.zone.at(at.to_f) }
    end

    def redis_key
      "omni:budget:#{@portfolio_id || (@waba_id ? "waba:#{@waba_id}" : "inbox:#{@channel_config.inbox_id}")}"
    end

    def trimmed_count(conn)
      conn.zremrangebyscore(redis_key, '-inf', WINDOW.ago.to_f)
      conn.zcard(redis_key)
    end

    def resolve_tier(raw_tier)
      normalized = raw_tier.to_s.strip.upcase
      return [normalized, TIER_LIMITS[normalized], false] if normalized.present? && TIER_LIMITS.key?(normalized)

      [nil, FALLBACK_LIMIT, true]
    end

    # person => time of the latest send, of the whole day or since the last look
    def sent_identities(last)
      since = [WINDOW.ago, last && (last - OVERLAP)].compact.max
      inbox_ids = portfolio_inbox_ids
      identities = {}
      collect_campaign_identities(identities, inbox_ids, since)
      collect_direct_template_identities(identities, inbox_ids, since)
      identities
    end

    def collect_campaign_identities(identities, inbox_ids, since)
      Omni::CampaignRecipient.where(campaign_id: Omni::Campaign.where(inbox_id: inbox_ids).select(:id))
                             .where(status: COUNTED_STATUSES, sent_at: (since - LATE_MARK)..)
                             .where("sent_at >= ? OR status = 'unknown'", since)
                             .pluck(:phone_hmac, :bsuid_hmac, :sent_at)
                             .each do |phone_hmac, bsuid_hmac, sent_at|
                               note(identities, phone_hmac.presence || bsuid_hmac.presence, sent_at)
                             end
    end

    # A template sent from the dashboard is saved as `outgoing` with its template_params.
    def collect_direct_template_identities(identities, inbox_ids, since)
      recent = ::Message.where(inbox_id: inbox_ids, created_at: since..)
      templates = recent.where(message_type: :template).or(
        recent.where(message_type: :outgoing).where("messages.additional_attributes -> 'template_params' IS NOT NULL")
      )
      # Message stores content_attributes with coder: JSON, which can be double-encoded in Postgres.
      rows = templates.where("NULLIF(messages.content_attributes #>> '{}', '')::jsonb ->> 'campaign_id' IS NULL")
                      .joins(conversation: %i[contact contact_inbox])
                      .pluck('contacts.phone_number', 'contact_inboxes.source_id', 'conversations.contact_id',
                             'messages.created_at')

      rows.each do |phone, source_id, contact_id, created_at|
        note(identities, identity_key_for_message(phone, source_id, contact_id), created_at)
      end
    end

    def note(identities, key, time)
      identities[key] = [identities[key], time].compact.max if key
    end

    def identity_key_for_message(phone, source_id, contact_id)
      src = source_id.to_s.strip
      if phone.present?
        Omni::PhoneHmac.for_phone(phone) || "contact:#{contact_id}"
      elsif src.match?(RegexHelper::WHATSAPP_BSUID_REGEX)
        Omni::PhoneHmac.for_bsuid(src) || "contact:#{contact_id}"
      else
        Omni::PhoneHmac.for_phone(src) || "contact:#{contact_id}"
      end
    end
  end
end
