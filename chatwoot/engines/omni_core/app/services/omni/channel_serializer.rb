# frozen_string_literal: true

module Omni
  class ChannelSerializer
    include Omni::ChannelConnectionState

    def initialize(base_url: nil)
      @base_url = (base_url.presence || ENV.fetch('FRONTEND_URL', 'http://localhost:8088')).chomp('/')
    end

    def summary(config)
      {
        id: config.id,
        inbox_id: config.inbox_id,
        name: config.inbox.name,
        channel_kind: config.channel_kind,
        tag: config.tag,
        brand_label: config.brand_label,
        enabled: config.enabled,
        **connection_state(config),
        banner_url: config.banner_url,
        website_token: web_widget(config)&.website_token,
        created_at: config.created_at.iso8601,
        updated_at: config.updated_at.iso8601
      }.merge(whatsapp_state(config))
    end

    def detail(config)
      summary(config).merge(
        external_account_id: config.external_account_id,
        webhook_verify_token: verify_token_for(config),
        webhook_url: webhook_url_for(config),
        masked_credentials: config.masked_credentials,
        channel_details: channel_details(config).merge(meta_webhook_error(config)),
        widget_settings: config.channel_kind == 'webchat' ? config.resolved_widget_settings : nil,
        inactivity_settings: config.inactivity_capable? ? config.inactivity_settings : nil,
        deploy: config.channel_kind == 'webchat' ? webchat_deploy(config) : nil
      )
    end

    private

    # The campaign screens list numbers from the summary: a masked number and what Meta restricted.
    def whatsapp_state(config)
      return {} unless config.channel_kind == 'whatsapp_cloud'

      {
        phone_masked: Omni::PhoneHmac.mask(config.inbox.channel.phone_number),
        restriction: Omni::CampaignSendGate.restriction_state(config)
      }
    end

    def web_widget(config)
      ch = config.inbox.channel
      ch.is_a?(::Channel::WebWidget) ? ch : nil
    end

    def channel_details(config)
      ch = config.inbox.channel
      case config.channel_kind
      when 'webchat' then webchat_details(ch)
      when 'whatsapp_cloud' then whatsapp_details(ch)
      when 'messenger' then { page_id: ch.page_id }
      when 'instagram_dm' then { instagram_id: ch.instagram_id, auth_type: ch.auth_type, expires_at: ch.expires_at&.iso8601 }
      when 'facebook_comments', 'instagram_comments'
        { external_account_id: config.external_account_id, api_identifier: ch.identifier }
      when 'email' then email_details(ch)
      else {}
      end
    end

    def webchat_details(channel)
      {
        website_url: channel.website_url,
        website_token: channel.website_token,
        hmac_mandatory: channel.hmac_mandatory,
        hmac_token_masked: mask_token(channel.hmac_token),
        allowed_domains: channel.allowed_domains.to_s
      }
    end

    def whatsapp_details(channel)
      {
        phone_number: channel.phone_number,
        provider: channel.provider,
        phone_number_id: channel.provider_config['phone_number_id'],
        quality_rating: channel.phone_number_health.to_h['quality_rating'],
        business_account_id: channel.provider_config['business_account_id'],
        webhook_error: webhook_error(channel),
        app_callback_url: (app_callback_url unless Omni::WhatsappAppWebhook.seen?(channel)),
        templates_count: Array(channel.message_templates).size,
        templates_updated_at: channel.message_templates_last_updated&.iso8601,
        marketing_api: Omni::WhatsappMarketingRoute.new(channel).summary,
        messaging_account_id: Omni::WhatsappMarketingRoute.new(channel).messaging_account_id
      }
    end

    # A number made here that was never subscribed says so, whenever it was connected.
    def webhook_error(channel)
      config = channel.provider_config
      return config[Omni::WhatsappWebhookSubscriber::ERROR_KEY] if config[Omni::WhatsappWebhookSubscriber::ERROR_KEY]

      return 'not_subscribed' if config['source'] == 'manual_setup_v2' && !config[Omni::WhatsappWebhookSubscriber::SUCCESS_KEY]

      # Meta could not tell whose app it is, and nothing has passed the signature check since.
      'no_signed_event' if config[Omni::WhatsappAppCheck::KEY] && !Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id)&.last_inbound_at
    end

    def app_callback_url
      "#{Omni::MetaWebhookAddress.base}/webhooks/whatsapp"
    end

    def email_details(channel)
      {
        email: channel.email,
        forward_to_email: channel.forward_to_email,
        imap_enabled: channel.imap_enabled,
        imap_address: channel.imap_address,
        imap_port: channel.imap_port,
        imap_login: channel.imap_login,
        imap_enable_ssl: channel.imap_enable_ssl,
        smtp_enabled: channel.smtp_enabled,
        smtp_address: channel.smtp_address,
        smtp_port: channel.smtp_port,
        smtp_login: channel.smtp_login,
        smtp_domain: channel.smtp_domain
      }
    end

    # The WhatsApp webhook controller checks the token kept on the number itself.
    def verify_token_for(config)
      return config.webhook_verify_token unless config.channel_kind == 'whatsapp_cloud'

      config.inbox.channel.provider_config['webhook_verify_token']
    end

    def webhook_url_for(config)
      base = Omni::MetaWebhookAddress.base(@base_url)
      case config.channel_kind
      when 'facebook_comments', 'instagram_comments'
        "#{base}/api/omni/v1/webhooks/meta/comments"
      when 'whatsapp_cloud'
        "#{base}/webhooks/whatsapp/#{config.inbox.channel.phone_number}"
      when 'messenger' then "#{base}/bot"
      when 'instagram_dm' then "#{base}/webhooks/instagram"
      end
    end

    def webchat_deploy(config)
      token = web_widget(config)&.website_token
      widget_src = "#{@base_url}/widget/fonex-omni-widget.iife.js"
      preview_url = "#{@base_url}/app/setup/channels/#{config.id}/preview"
      {
        website_token: token,
        widget_script_url: widget_src,
        preview_url: preview_url,
        web_snippet: <<~HTML.strip,
          <script
            src="#{widget_src}"
            data-website-token="#{token}"
            data-base-url="#{@base_url}"
            async
          ></script>
        HTML
        mobile_sdk: {
          webview_url: "#{@base_url}/widget/mobile.html?token=#{token}&baseUrl=#{ERB::Util.url_encode(@base_url)}",
          ios_swift_hint: "WKWebView load URL with websiteToken=#{token}",
          android_kotlin_hint: "WebView loadUrl with JavaScriptInterface FonexOmniMobile (token=#{token})"
        }
      }
    end

    def mask_token(token)
      str = token.to_s
      return nil if str.empty?

      "****#{str[-4..]}"
    end
  end
end
