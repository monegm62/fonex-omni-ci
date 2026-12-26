# frozen_string_literal: true

module Omni
  # Account and template events only reach the app's own callback, which the owner sets in Meta.
  # Remembers that it works: an event arrived for the number, or Meta verified that address.
  module WhatsappAppWebhook
    KEY = 'app_webhook_seen'
    ALERTED = 'app_webhook_alerted'
    # A new number has this long to be set up before the admins hear of it.
    SETUP_TIME = 1.day
    # One per installation, as the verify token of that address is.
    VERIFIED = 'OMNI_WHATSAPP_APP_WEBHOOK_VERIFIED'

    def self.event_seen!(configs)
      seen!(::Channel::Whatsapp.where(id: configs.map { |cfg| cfg.inbox.channel_id }))
    end

    def self.seen!(channels)
      channels.where("provider_config->>'#{KEY}' IS NULL")
              .update_all("provider_config = jsonb_set(provider_config, '{#{KEY}}', 'true')")
    end
    private_class_method :seen!

    # channel: the one whose verify token Meta sent, when it was not the installation's. The address belongs to
    # its app, so every number with that app's secret has it.
    def self.verified!(channel = nil)
      secret = channel&.provider_config&.dig('app_secret').presence
      return seen!(::Channel::Whatsapp.where("provider_config->>'app_secret' IN (?)", EncryptedJsonKeys.stored_forms(secret))) if secret

      ::InstallationConfig.create_with(value: true).find_or_create_by!(name: VERIFIED)
    rescue ActiveRecord::RecordNotUnique
      nil
    end

    # Without these events every pause that depends on Meta's warnings is off: the bell says so, once per number.
    def self.alert_missing!(now: Time.current)
      verified_at = ::InstallationConfig.where(name: VERIFIED).pick(:created_at)
      return if verified_at && one_app?

      # Before this was kept for each number, one mark stood for whichever number was verified: no older number is
      # accused. Its page still says that nothing has arrived.
      since = verified_at || Time.zone.at(0)
      ::Channel::Whatsapp.joins(:account).merge(::Account.active)
                         .where(provider: 'whatsapp_cloud', created_at: since..(now - SETUP_TIME))
                         .where("provider_config->>'#{KEY}' IS NULL AND provider_config->>'#{ALERTED}' IS NULL")
                         .find_each { |channel| alert!(channel) }
    end

    def self.alert!(channel)
      config = Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id, enabled: true)
      return unless config

      first = ::Channel::Whatsapp.where(id: channel.id).where("provider_config->>'#{ALERTED}' IS NULL")
                                 .update_all("provider_config = jsonb_set(provider_config, '{#{ALERTED}}', 'true')") == 1
      return unless first

      Omni::AuditLog.record!(
        action: 'whatsapp.app_webhook_missing', account_id: config.account_id,
        target_type: 'Omni::ChannelConfig', target_id: config.id, metadata: { channel: config.inbox.name }
      )
    end
    private_class_method :alert!

    def self.seen?(channel)
      channel.provider_config[KEY].present? || (::InstallationConfig.exists?(name: VERIFIED) && one_app?)
    end

    # The settings to save after a change: another app or business account has to show itself again.
    def self.carry_over(before, after)
      changed = ->(key) { before[key].to_s != after[key].to_s }
      ::InstallationConfig.where(name: VERIFIED).destroy_all if changed.call('app_secret')
      changed.call('app_secret') || changed.call('business_account_id') ? after.except(KEY, ALERTED) : after
    end

    # A verified callback speaks for one app. Counted in the database, so no secret is loaded.
    def self.one_app?
      ::Channel::Whatsapp.where(provider: 'whatsapp_cloud')
                         .pick(Arel.sql("COUNT(DISTINCT COALESCE(provider_config->>'app_secret', ''))"))
                         .to_i <= 1
    end
    private_class_method :one_app?
  end
end
