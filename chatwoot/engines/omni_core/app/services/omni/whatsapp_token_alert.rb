# frozen_string_literal: true

module Omni
  # Tells the admins that Meta refused a number's access token (190): once per token,
  # however many messages or campaigns run into it. A new token clears the note.
  module WhatsappTokenAlert
    KEY = 'token_alerted'

    def self.call(channel)
      config = Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id)
      return false unless config && first_time?(channel)

      Omni::AuditLog.record!(
        action: 'whatsapp.token_invalid', account_id: config.account_id,
        target_type: 'Omni::ChannelConfig', target_id: config.id,
        metadata: { channel: config.inbox.name, severity: 'warning' }
      )
      true
    end

    # One statement, so two workers cannot both be first. Skips the check against Meta a save would run.
    def self.first_time?(channel)
      ::Channel::Whatsapp
        .where(id: channel.id)
        .where("provider_config->>'#{KEY}' IS NULL")
        # The token that was refused, so a late answer about an old one says nothing about the new one.
        .where("provider_config->>'api_key' IS NOT DISTINCT FROM ? OR provider_config->>'api_key' IN (?)",
               channel.provider_config['api_key'], EncryptedJsonKeys.stored_forms(channel.provider_config['api_key']))
        .update_all("provider_config = jsonb_set(provider_config, '{#{KEY}}', 'true')") == 1
    end
    private_class_method :first_time?
  end
end
