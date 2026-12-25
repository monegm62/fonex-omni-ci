# frozen_string_literal: true

module Omni
  class ChannelProvisioner
    include Omni::ChannelBuilders

    class ProvisionError < StandardError; end
    class LimitExceededError < ProvisionError; end

    CREDENTIAL_KEYS = %i[
      api_key app_secret page_access_token user_access_token
      access_token imap_password smtp_password phone_number_id business_account_id
    ].freeze

    def initialize(account:)
      @account = account
    end

    def create!(kind:, attrs:)
      kind = kind.to_s
      raise ProvisionError, "Unsupported channel kind: #{kind}" unless Omni::ChannelConfig::KINDS.include?(kind)

      enforce_license_limit!(kind)
      Omni::MailHostCheck.call!(attrs) if kind == 'email'

      config = ActiveRecord::Base.transaction do
        Omni::License.hold_channel_limit!(@account.id) { |full| raise LimitExceededError, full }
        channel = build_chatwoot_channel!(kind, attrs)
        inbox = ::Inbox.create!(account: @account, name: attrs[:name].to_s.strip, channel: channel)
        config = Omni::ChannelConfig.new(
          account: @account,
          inbox: inbox,
          channel_kind: kind,
          tag: attrs[:tag].to_s.strip,
          brand_label: resolve_brand_label(kind, attrs),
          enabled: attrs[:enabled].nil? || ActiveModel::Type::Boolean.new.cast(attrs[:enabled]),
          connection_status: 'connected',
          banner_url: attrs[:banner_url].presence,
          widget_settings: Omni::ChannelConfig.merge_widget_settings(attrs[:widget_settings]),
          external_account_id: resolve_external_id(kind, attrs),
          webhook_verify_token: attrs[:webhook_verify_token].presence
        )
        extract_credentials(attrs).presence&.then { |creds| config.credentials = creds }
        config.save!
        config
      end
      # After the commit: Meta calls back to check the token while we are still asking.
      Omni::WhatsappWebhookSubscriber.call(config) if kind == 'whatsapp_cloud'
      config
    end

    def update!(config:, attrs:)
      before = Omni::WhatsappWebhookSubscriber.settings_of(config)
      Omni::MailHostCheck.call!(attrs) if config.channel_kind == 'email'
      ActiveRecord::Base.transaction do
        config.inbox.update!(name: attrs[:name].to_s.strip) if attrs[:name].present?
        update_chatwoot_channel!(config, attrs)
        apply_config_attributes!(config, attrs)
        config.save!
      end
      Omni::WhatsappWebhookSubscriber.call(config) if Omni::WhatsappWebhookSubscriber.settings_of(config) != before
      config
    end

    def destroy!(config:)
      ActiveRecord::Base.transaction do
        inbox = config.inbox
        config.destroy!
        inbox.destroy!
      end
    end

    private

    def enforce_license_limit!(kind)
      license = Omni::License.for_account(@account.id)
      raise LimitExceededError, license.channels_full_message if license.channels_full?
      return if license.can_connect?(kind, @account.id)

      raise LimitExceededError, "Channel limit reached for #{kind} (#{license.limit_for(kind)}/#{license.limit_for(kind)})"
    end

    def apply_config_attributes!(config, attrs)
      config.tag = attrs[:tag].to_s.strip if attrs.key?(:tag)
      config.brand_label = attrs[:brand_label] if attrs.key?(:brand_label)
      config.enabled = ActiveModel::Type::Boolean.new.cast(attrs[:enabled]) if attrs.key?(:enabled)
      config.banner_url = attrs[:banner_url] if attrs.key?(:banner_url)
      config.external_account_id = resolve_external_id(config.channel_kind, attrs) if external_id_present?(attrs)

      if attrs[:widget_settings].is_a?(Hash)
        config.widget_settings = Omni::ChannelConfig.merge_widget_settings(
          attrs[:widget_settings],
          base: config.resolved_widget_settings
        )
      end

      if attrs[:inactivity_settings].is_a?(Hash)
        config.inactivity_settings = Omni::ChannelConfig.inactivity_from(attrs[:inactivity_settings], config.inactivity_settings)
      end

      new_creds = extract_credentials(attrs)
      config.credentials = config.credentials.merge(new_creds) if new_creds.any?
    end

    def update_chatwoot_channel!(config, attrs)
      channel = config.inbox.channel
      case config.channel_kind
      when 'webchat' then update_webchat_channel!(channel, attrs)
      when 'email' then update_email_channel!(channel, attrs)
      when 'whatsapp_cloud' then update_whatsapp_channel!(channel, attrs)
      when 'messenger' then update_messenger_channel!(channel, attrs)
      when 'instagram_dm' then update_instagram_channel!(channel, attrs)
      end
    end

    def update_webchat_channel!(channel, attrs)
      ws = attrs[:widget_settings].is_a?(Hash) ? attrs[:widget_settings].deep_stringify_keys : {}
      updates = webchat_updates_hash(attrs, ws)
      channel.update!(updates) if updates.any?
      sync_webchat_flags!(channel, ws['advanced'])
    end

    def webchat_updates_hash(attrs, widget_cfg)
      appearance = widget_cfg['appearance'].is_a?(Hash) ? widget_cfg['appearance'] : {}
      security = widget_cfg['security'].is_a?(Hash) ? widget_cfg['security'] : {}
      advanced = widget_cfg['advanced'].is_a?(Hash) ? widget_cfg['advanced'] : {}
      bool = ActiveModel::Type::Boolean.new

      {
        website_url: attrs[:website_url].presence,
        widget_color: appearance['primary_color'].presence,
        welcome_title: appearance.key?('header_title') ? appearance['header_title'] : nil,
        welcome_tagline: appearance.key?('welcome_tagline') ? appearance['welcome_tagline'] : nil,
        allowed_domains: security.key?('allowed_domains') ? security['allowed_domains'].to_s : nil,
        hmac_mandatory: security.key?('hmac_mandatory') ? bool.cast(security['hmac_mandatory']) : nil,
        pre_chat_form_enabled: advanced.key?('enable_pre_chat_form') ? bool.cast(advanced['enable_pre_chat_form']) : nil
      }.compact
    end

    def update_email_channel!(channel, attrs)
      email_keys = %i[imap_enabled imap_address imap_port imap_login imap_password imap_enable_ssl
                      smtp_enabled smtp_address smtp_port smtp_login smtp_password smtp_domain]
      updates = attrs.slice(*email_keys).compact
      channel.update!(updates) if updates.any?
    end

    def update_whatsapp_channel!(channel, attrs)
      cfg = channel.provider_config.dup
      %w[phone_number_id business_account_id api_key app_secret].each { |k| cfg[k] = attrs[k.to_sym].to_s if attrs[k.to_sym].present? }
      cfg.delete(Omni::WhatsappTokenAlert::KEY) if attrs[:api_key].present?
      cfg = Omni::WhatsappAppWebhook.carry_over(channel.provider_config, cfg)
      channel.update!(provider_config: cfg) if cfg != channel.provider_config
      Omni::MissingAttachmentRetryService.on_token_renewed(channel) if attrs[:api_key].present?
    end

    def update_messenger_channel!(channel, attrs)
      updates = {}
      updates[:page_access_token] = attrs[:page_access_token] if attrs[:page_access_token].present?
      updates[:user_access_token] = attrs[:user_access_token] if attrs[:user_access_token].present?
      channel.update!(updates) if updates.any?
    end

    def update_instagram_channel!(channel, attrs)
      channel.update!(access_token: attrs[:access_token]) if attrs[:access_token].present?
    end

    def resolve_brand_label(kind, attrs)
      return attrs[:brand_label].to_s.strip if attrs[:brand_label].present?

      case kind
      when 'email' then attrs[:email].to_s
      when 'whatsapp_cloud' then attrs[:phone_number].to_s
      else attrs[:name].to_s.strip
      end
    end

    def resolve_external_id(kind, attrs)
      case kind
      when 'messenger', 'facebook_comments' then attrs[:page_id].presence
      when 'instagram_dm', 'instagram_comments' then attrs[:instagram_id].presence
      when 'whatsapp_cloud' then attrs[:phone_number_id].presence
      end
    end

    def external_id_present?(attrs)
      attrs[:page_id].present? || attrs[:instagram_id].present? || attrs[:phone_number_id].present?
    end

    def extract_credentials(attrs)
      CREDENTIAL_KEYS.each_with_object({}) do |key, out|
        val = attrs[key]
        out[key.to_s] = val.to_s if val.present?
      end
    end
  end
end
