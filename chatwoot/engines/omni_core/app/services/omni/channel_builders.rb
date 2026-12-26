# frozen_string_literal: true

module Omni
  module ChannelBuilders
    private

    def known_kind!(kind)
      ChannelConfig::KINDS.find { |known| known == kind } || raise(ChannelProvisioner::ProvisionError, "Unsupported channel kind: #{kind}")
    end

    def build_chatwoot_channel!(kind, attrs)
      case kind
      when 'webchat' then build_webchat_channel!(attrs)
      when 'whatsapp_cloud' then build_whatsapp_channel!(attrs)
      when 'messenger' then build_messenger_channel!(attrs)
      when 'instagram_dm' then build_instagram_channel!(attrs)
      when 'facebook_comments', 'instagram_comments' then build_comments_api_channel!(kind)
      when 'email' then build_email_channel!(attrs)
      end
    end

    def build_webchat_channel!(attrs)
      ws = attrs[:widget_settings].is_a?(Hash) ? attrs[:widget_settings].deep_stringify_keys : {}
      appearance = ws['appearance'].is_a?(Hash) ? ws['appearance'] : {}
      security = ws['security'].is_a?(Hash) ? ws['security'] : {}
      advanced = ws['advanced'].is_a?(Hash) ? ws['advanced'] : {}

      channel = ::Channel::WebWidget.create!(
        account: @account,
        website_url: attrs[:website_url].presence || 'https://widget.fonex-omni.local',
        widget_color: appearance['primary_color'].presence || '#1B2559',
        welcome_title: appearance['header_title'].presence || attrs[:name],
        welcome_tagline: appearance['welcome_tagline'].presence || 'We typically reply in a few minutes.',
        allowed_domains: security['allowed_domains'].to_s,
        hmac_mandatory: ActiveModel::Type::Boolean.new.cast(security['hmac_mandatory']) || false,
        pre_chat_form_enabled: ActiveModel::Type::Boolean.new.cast(advanced['enable_pre_chat_form']) || false
      )
      sync_webchat_flags!(channel, advanced)
      channel
    end

    def build_whatsapp_channel!(attrs)
      if attrs[:provider].present? && attrs[:provider].to_s != 'whatsapp_cloud'
        raise Omni::ChannelProvisioner::ProvisionError, 'Only official Meta WhatsApp Cloud API is supported'
      end

      ::Channel::Whatsapp.create!(
        account: @account,
        phone_number: attrs.fetch(:phone_number),
        provider: 'whatsapp_cloud',
        provider_config: {
          'phone_number_id' => attrs[:phone_number_id].to_s,
          'business_account_id' => attrs[:business_account_id].to_s,
          'api_key' => attrs[:api_key].to_s,
          'app_secret' => attrs[:app_secret].to_s,
          'webhook_verify_token' => attrs[:webhook_verify_token].presence || SecureRandom.hex(16),
          'source' => 'manual_setup_v2'
        }
      )
    end

    def build_messenger_channel!(attrs)
      page_token = attrs[:page_access_token].to_s
      ::Channel::FacebookPage.create!(
        account: @account,
        page_id: attrs.fetch(:page_id).to_s,
        page_access_token: page_token,
        user_access_token: attrs[:user_access_token].presence || page_token
      )
    end

    def build_instagram_channel!(attrs)
      ::Channel::Instagram.create!(
        account: @account,
        instagram_id: attrs.fetch(:instagram_id).to_s,
        access_token: attrs.fetch(:access_token).to_s,
        auth_type: attrs[:auth_type].presence || 'instagram_login',
        expires_at: attrs[:expires_at].presence || 60.days.from_now
      )
    end

    def build_comments_api_channel!(kind)
      ::Channel::Api.create!(
        account: @account,
        additional_attributes: { 'omni_channel_kind' => kind }
      )
    end

    def build_email_channel!(attrs)
      ::Channel::Email.create!(
        account: @account,
        email: attrs.fetch(:email).to_s.strip.downcase,
        imap_enabled: ActiveModel::Type::Boolean.new.cast(attrs[:imap_enabled]) || false,
        imap_address: attrs[:imap_address].to_s,
        imap_port: attrs[:imap_port].to_i,
        imap_login: attrs[:imap_login].to_s,
        imap_password: attrs[:imap_password].to_s,
        imap_enable_ssl: attrs[:imap_enable_ssl].nil? || ActiveModel::Type::Boolean.new.cast(attrs[:imap_enable_ssl]),
        smtp_enabled: ActiveModel::Type::Boolean.new.cast(attrs[:smtp_enabled]) || false,
        smtp_address: attrs[:smtp_address].to_s,
        smtp_port: attrs[:smtp_port].to_i,
        smtp_login: attrs[:smtp_login].to_s,
        smtp_password: attrs[:smtp_password].to_s,
        smtp_domain: attrs[:smtp_domain].to_s
      )
    end

    def sync_webchat_flags!(channel, advanced)
      return unless advanced.is_a?(Hash) && advanced.any?

      bool = ActiveModel::Type::Boolean.new
      channel.attachments = bool.cast(advanced['enable_attachments']) if advanced.key?('enable_attachments')
      channel.emoji_picker = bool.cast(advanced['enable_emoji_picker']) if advanced.key?('enable_emoji_picker')
      channel.allow_mobile_webview = bool.cast(advanced['allow_mobile_webview']) if advanced.key?('allow_mobile_webview')
      channel.save! if channel.changed?
    end
  end
end
