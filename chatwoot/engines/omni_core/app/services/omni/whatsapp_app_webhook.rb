# frozen_string_literal: true

module Omni
  # Account and template events only reach the app's own callback, which the owner sets in Meta.
  # Remembers that it works: an event arrived for the number, or Meta verified that address.
  module WhatsappAppWebhook
    KEY = 'app_webhook_seen'
    # One per installation, as the verify token of that address is.
    VERIFIED = 'OMNI_WHATSAPP_APP_WEBHOOK_VERIFIED'

    def self.event_seen!(configs)
      ::Channel::Whatsapp
        .where(id: configs.map { |cfg| cfg.inbox.channel_id })
        .where("provider_config->>'#{KEY}' IS NULL")
        .update_all("provider_config = jsonb_set(provider_config, '{#{KEY}}', 'true')")
    end

    def self.verified!
      ::InstallationConfig.create_with(value: true).find_or_create_by!(name: VERIFIED)
    rescue ActiveRecord::RecordNotUnique
      nil
    end

    def self.seen?(channel)
      channel.provider_config[KEY].present? || (::InstallationConfig.exists?(name: VERIFIED) && one_app?)
    end

    # The settings to save after a change: another app or business account has to show itself again.
    def self.carry_over(before, after)
      changed = ->(key) { before[key].to_s != after[key].to_s }
      ::InstallationConfig.where(name: VERIFIED).destroy_all if changed.call('app_secret')
      changed.call('app_secret') || changed.call('business_account_id') ? after.except(KEY) : after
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
