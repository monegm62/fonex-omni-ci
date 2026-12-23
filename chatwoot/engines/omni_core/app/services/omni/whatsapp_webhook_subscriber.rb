# frozen_string_literal: true

module Omni
  # Subscribes the app to the number's business account and gives Meta this server's callback
  # address: Channel::Whatsapp leaves channels made here (manual_setup_v2) to their creator.
  # The outcome is kept on the channel as a code; Meta's answer is never stored.
  class WhatsappWebhookSubscriber
    ERROR_KEY = 'webhook_error'
    SUCCESS_KEY = 'webhook_subscribed'
    HTTP_TIMEOUT = 5
    LOCAL_SUFFIXES = %w[.local .localhost .test .lan .internal].freeze

    def self.call(config)
      new(config.inbox.channel).call
    end

    # What Meta's subscription of a number depends on; nil for other kinds.
    def self.settings_of(config)
      return unless config.channel_kind == 'whatsapp_cloud'

      config.inbox.channel.provider_config.values_at('phone_number_id', 'business_account_id', 'api_key', 'app_secret')
    end

    def initialize(channel)
      @channel = channel
    end

    # nil when Meta accepted, else 'address_not_public' or 'refused'.
    def call
      return remember('address_not_public') unless public_address?

      # Noted first: a request timeout raises past every rescue and must not leave the number looking fine.
      remember('refused')
      remember(subscribe)
    end

    private

    def subscribe
      # Not #perform: that also registers the number and sets a PIN.
      Whatsapp::WebhookSetupService.new(@channel).register_callback(http_timeout: HTTP_TIMEOUT)
      nil
    rescue StandardError => e
      Rails.logger.warn("[WHATSAPP] Webhook subscription failed channel_id=#{@channel.id} #{e.class}")
      'refused'
    end

    def public_address?
      url = URI.parse(Omni::MetaWebhookAddress.base.to_s)
      url.is_a?(URI::HTTPS) && public_host?(url.hostname.to_s)
    rescue URI::InvalidURIError
      false
    end

    def public_host?(host)
      address = IPAddr.new(host)
      !(address.private? || address.loopback? || address.link_local? || address.to_i.zero?)
    rescue IPAddr::InvalidAddressError
      host.include?('.') && !host.end_with?(*LOCAL_SUFFIXES)
    end

    # Writes its own two keys only, and not through a save: that checks the channel against Meta again.
    def remember(error)
      changes = error ? { ERROR_KEY => error } : { SUCCESS_KEY => true }
      ::Channel::Whatsapp
        .where(id: @channel.id)
        .update_all(['provider_config = (provider_config - ?::text - ?::text) || ?::jsonb', ERROR_KEY, SUCCESS_KEY, changes.to_json])
      @channel.reload
      error
    end
  end
end
