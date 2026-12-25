# frozen_string_literal: true

module Omni
  # Encrypts the channel secrets written before the keys existed (security review, finding 12).
  # Safe to run again. Reports counts only, never a value.
  module ChannelSecretsEncryptor
    MODELS = %w[
      Channel::Whatsapp Channel::Email Channel::FacebookPage Channel::Instagram Channel::Api Channel::Telegram
      Channel::Line Channel::TwilioSms Channel::Tiktok Channel::TwitterProfile AgentBot Integrations::Hook
      Omni::ChannelConfig
    ].freeze

    def self.call
      raise 'No encryption key: set OMNI_SECRETS_KEY' unless Chatwoot.encryption_configured?

      MODELS.to_h { |name| [name, encrypt_all(name.constantize)] }
    end

    # Writes columns only: a save would check each channel against its provider again.
    def self.encrypt_all(model)
      json = model.type_for_attribute('provider_config').is_a?(EncryptedJsonKeys)
      count = 0
      model.find_each do |record|
        record.encrypt
        record.update_columns(provider_config: record.provider_config) if json
        count += 1
      end
      count
    end
    private_class_method :encrypt_all
  end
end
