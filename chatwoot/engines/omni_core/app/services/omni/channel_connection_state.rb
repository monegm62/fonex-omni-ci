# frozen_string_literal: true

module Omni
  # Mixed into ChannelSerializer: what the channel page says about the connection to Meta.
  module ChannelConnectionState
    private

    # Without any app secret every webhook of the number is rejected, so the channel says so
    # instead of staying "connected" while messages never arrive. The text is the model's own.
    def connection_state(config)
      channel = config.inbox.channel
      if channel.is_a?(::Channel::Whatsapp) && channel.app_secret_pending? &&
         GlobalConfigService.load('WHATSAPP_APP_SECRET', nil).blank?
        return { connection_status: 'disconnected', last_error: 'App secret is required' }
      end
      if %w[messenger instagram_dm].include?(config.channel_kind) && !config.meta_app_secret_known?
        return { connection_status: 'disconnected', last_error: 'App secret is required' }
      end

      if Omni::ChannelHealthEvaluator.meta_token_refused?(channel)
        return { connection_status: 'disconnected', last_error: Omni::MetaAccountProof::TOKEN_REFUSED }
      end

      { connection_status: config.connection_status, last_error: config.last_error }
    end

    # A channel that never got anything and was never subscribed by us says so; one that works is left alone.
    def meta_webhook_error(config)
      return {} unless Omni::ChannelMetaConcern::KINDS.include?(config.channel_kind)

      state = config.webhook_state || ('not_subscribed' if config.last_inbound_at.nil?)
      { webhook_error: (state unless state == Omni::MetaPageSubscriber::SUBSCRIBED) }
    end
  end
end
