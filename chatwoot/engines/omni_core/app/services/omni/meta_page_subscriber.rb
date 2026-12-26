# frozen_string_literal: true

module Omni
  # Asks Meta to send a Page's (or an Instagram account's) events to the app of the channel's token.
  # Without it no comment and no message arrives, whatever callback address the app has.
  # https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-pages
  # The outcome is kept on the channel as a code, as for WhatsApp; Meta's answer is never stored.
  class MetaPageSubscriber
    SUBSCRIBED = 'subscribed'
    MESSAGE_FIELDS = %w[messages message_deliveries message_echoes message_reads standby messaging_handovers
                        messaging_postbacks messaging_referrals].freeze
    COMMENT_FIELDS = %w[feed].freeze
    INSTAGRAM_FIELDS = { 'instagram_dm' => %w[messages message_reactions messaging_seen], 'instagram_comments' => %w[comments] }.freeze
    POLICY_FIELDS = %w[messaging_policy_enforcement business_integrity].freeze

    # nil when Meta accepted, else 'refused' or 'address_not_public'.
    def self.call(config)
      new(config).call
    end

    # An app has one subscription for an account, so a call names what both our channels of it need. Then only
    # its own: a token without one permission is refused as a whole.
    def self.instagram_attempts(instagram_id, kind)
      others = Omni::ChannelConfig.where(channel_kind: INSTAGRAM_FIELDS.keys, external_account_id: instagram_id.to_s)
                                  .where.not(channel_kind: kind)
                                  .select { |config| config.channel_kind == 'instagram_dm' || instagram_login?(config) }
      own = INSTAGRAM_FIELDS.fetch(kind)
      [own | INSTAGRAM_FIELDS.values_at(*others.map(&:channel_kind)).flatten, own].uniq
    end

    def self.instagram_login?(config) = config.credentials.to_h['access_token'].to_s.match?(Omni::MetaGraphClient::INSTAGRAM_TOKEN)

    def initialize(config, graph: Omni::MetaGraphClient.new)
      @config = config
      @graph = graph
    end

    def call
      return unless Omni::ChannelMetaConcern::KINDS.include?(@config.channel_kind)

      # Messenger and Instagram messages were always asked for: the admin may reach us through a relay we do not know.
      reachable = Omni::MetaWebhookAddress.public?
      return remember('address_not_public') unless reachable || !@config.comment_channel?

      remember(subscribe || ('address_not_public' unless reachable))
    end

    private

    def subscribe
      return @config.inbox.channel.subscribe! && nil if @config.channel_kind == 'instagram_dm'
      return subscribe_instagram if @config.channel_kind == 'instagram_comments' && self.class.instagram_login?(@config)

      page = page_id
      # Meta does not say whether a later call replaces the fields of an earlier one, so all of them are named.
      wanted = own_fields | fields_of_others(page)
      attempts = [wanted | POLICY_FIELDS, wanted, own_fields].uniq
      accepted = attempts.any? { |fields| accepted?(page, fields) }
      # Only a token of the Page can subscribe it, so this also tells whose Page it is.
      if @config.channel_kind == 'facebook_comments' || (accepted && @config.channel_kind == 'messenger')
        @config.update_columns(account_proof: accepted ? 'verified' : nil)
      end
      accepted ? nil : 'refused'
    rescue StandardError => e
      Rails.logger.warn("[MetaPageSubscriber] channel_config_id=#{@config.id} #{e.class}")
      'refused'
    end

    def subscribe_instagram
      accepted = self.class.instagram_attempts(@config.external_account_id, @config.channel_kind).any? do |wanted|
        @graph.subscribe_instagram(account_external_id: @config.external_account_id, fields: wanted,
                                   access_token: token)['success'].to_s == 'true'
      rescue Omni::MetaGraphClient::ApiError => e
        Rails.logger.warn("[MetaPageSubscriber] channel_config_id=#{@config.id} fields=#{wanted.size} code=#{e.code_label}")
        false
      end
      accepted ? nil : 'refused'
    end

    # One field the token has no permission for refuses the whole call: then fewer are asked.
    def accepted?(page, fields)
      @graph.subscribe_page(page_id: page, fields: fields, access_token: token)['success'].to_s == 'true'
    rescue Omni::MetaGraphClient::ApiError => e
      Rails.logger.warn("[MetaPageSubscriber] channel_config_id=#{@config.id} fields=#{fields.size} code=#{e.code_label}")
      false
    end

    def own_fields = @config.channel_kind == 'messenger' ? MESSAGE_FIELDS : COMMENT_FIELDS

    def fields_of_others(page)
      Omni::ChannelConfig.where(channel_kind: %w[messenger facebook_comments], external_account_id: page).where.not(id: @config.id)
                         .pluck(:channel_kind).flat_map { |kind| kind == 'messenger' ? MESSAGE_FIELDS : COMMENT_FIELDS }.uniq
    end

    # Comments of an Instagram account come through the app installed on its Page, whose token this is.
    def page_id
      case @config.channel_kind
      when 'instagram_comments' then @graph.token_owner(access_token: token)
      when 'messenger' then @config.inbox.channel.page_id
      else @config.external_account_id
      end
    end

    def token
      @token ||= if @config.channel_kind == 'messenger'
                   @config.inbox.channel.page_access_token
                 else
                   Omni::InstagramCommentToken.current(@config)
                 end
    end

    def remember(error)
      @config.update_columns(webhook_state: error || SUBSCRIBED)
      error
    end
  end
end
