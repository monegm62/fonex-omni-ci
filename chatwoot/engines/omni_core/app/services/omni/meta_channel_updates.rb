# frozen_string_literal: true

module Omni
  # What Omni::ChannelProvisioner changes on the channels that belong to Meta.
  module MetaChannelUpdates
    private

    # Before the transaction, because it asks Meta.
    def prove_meta_account!(kind, attrs)
      page_id = resolve_external_id(kind, attrs)
      Omni::MetaAccountProof.require!(kind, page_id, attrs).tap do
        @given_up = Omni::MetaAccountProof.given_up(page_id, @account.id) if kind == 'messenger'
      end
    end

    # Inside it, so that nothing is given up when the new channel is not saved.
    def release_pages_given_up!
      Omni::MetaAccountProof.release!(@given_up) if @given_up
    end

    # The channel stays with its Page or account: only its token changes.
    def new_token_proof!(config, attrs)
      return if attrs[:page_access_token].blank? && attrs[:access_token].blank?

      channel = config.inbox.channel
      attrs = attrs.merge(auth_type: channel.auth_type) if channel.is_a?(::Channel::Instagram)
      proof = Omni::MetaAccountProof.require!(config.channel_kind, channel.try(:page_id) || channel.try(:instagram_id), attrs)
      # Its Page went to another company meanwhile.
      if config.account_proof == 'mismatch' && channel.is_a?(::Channel::FacebookPage) &&
         Omni::MetaAccountProof.taken_by_another_company?(channel)
        Omni::MetaAccountProof.refuse!(Omni::MetaAccountProof::PAGE_TAKEN)
      end
      proof
    end

    # After the commit: Meta calls back to check the token while we are still asking.
    # Messenger and Instagram channels ask by themselves when they are created.
    def subscribe_to_webhooks(config)
      Omni::WhatsappWebhookSubscriber.call(config) if config.channel_kind == 'whatsapp_cloud'
      Omni::WhatsappTemplateSyncJob.request(config) if config.channel_kind == 'whatsapp_cloud'
      Omni::MetaPageSubscriber.call(config) if config.comment_channel?
    end

    def store_credentials(config, attrs)
      extract_credentials(attrs).presence&.then { |creds| config.credentials = creds }
    end

    def forget_old_access(config)
      # The daily renewal marks a dead token; a new one is asked about again when it is subscribed.
      dead = config.last_error == 'meta_token_refused' ? { connection_status: 'connected', last_error: nil } : {}
      config.assign_attributes(account_proof: nil, token_expires_at: nil, **dead)
    end

    def new_comment_access?(attrs)
      attrs.values_at(:page_access_token, :access_token, :page_id, :instagram_id).any?(&:present?)
    end

    def update_whatsapp_channel!(channel, attrs)
      cfg = channel.provider_config.dup
      %w[phone_number_id business_account_id api_key app_secret].each { |k| cfg[k] = attrs[k.to_sym].to_s if attrs[k.to_sym].present? }
      cfg.delete(Omni::WhatsappTokenAlert::KEY) if attrs[:api_key].present?
      # The Messaging account that is charged belongs to the old business account.
      moved = cfg['business_account_id'] != channel.provider_config['business_account_id']
      cfg.delete(Omni::WhatsappMarketingRoute::MESSAGING_ACCOUNT_KEY) if moved
      cfg = Omni::WhatsappAppWebhook.carry_over(channel.provider_config, cfg)
      channel.update!(provider_config: cfg) if cfg != channel.provider_config
      Omni::WhatsappMarketingRoute.new(channel).configure!(**sending_settings!(attrs))
      Omni::MissingAttachmentRetryService.on_token_renewed(channel) if attrs[:api_key].present?
    end

    def sending_settings!(attrs)
      route = attrs[:marketing_route].presence
      account = attrs[:messaging_account_id]&.to_s&.strip
      if route && Omni::WhatsappMarketingRoute::ROUTES.exclude?(route)
        raise Omni::ChannelProvisioner::ProvisionError, 'Unknown choice for marketing templates'
      end
      if account.present? && !account.match?(Omni::WhatsappMarketingRoute::MESSAGING_ACCOUNT_FORMAT)
        raise Omni::ChannelProvisioner::ProvisionError, 'The Messaging account ID contains digits only'
      end

      { route: route, messaging_account_id: account }
    end

    def update_messenger_channel!(channel, attrs)
      updates = {}
      updates[:page_access_token] = attrs[:page_access_token] if attrs[:page_access_token].present?
      updates[:user_access_token] = attrs[:user_access_token] if attrs[:user_access_token].present?
      channel.update!(updates) if updates.any?
    end

    def update_instagram_channel!(channel, attrs)
      channel.update!(access_token: attrs[:access_token], expires_at: 60.days.from_now) if attrs[:access_token].present?
    end
  end
end
