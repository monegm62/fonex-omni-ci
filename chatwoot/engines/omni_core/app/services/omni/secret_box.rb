# frozen_string_literal: true

require 'base64'
require 'digest'
require 'json'
require 'openssl'

module Omni
  class SecretBox
    class ConfigurationError < StandardError; end
    class DecryptionError < StandardError; end

    CIPHER_ALGO = 'aes-256-gcm'
    PREFIX = 'v1:'
    NONCE_BYTES = 12
    TAG_BYTES = 16

    class << self
      def validate!(env: ENV, production: Rails.env.production?)
        return unless production
        return if ActiveModel::Type::Boolean.new.cast(env['SECRET_KEY_BASE_DUMMY'])

        key_file = env['OMNI_SECRETS_KEY_FILE'].to_s.strip
        raw_key = env['OMNI_SECRETS_KEY'].to_s.strip
        missing_both = key_file.empty? && raw_key.empty?
        raise ConfigurationError, 'OMNI_SECRETS_KEY_FILE or OMNI_SECRETS_KEY must be set in production' if missing_both
        return if key_file.empty? || File.readable?(key_file)

        raise ConfigurationError, "OMNI_SECRETS_KEY_FILE is not readable: #{key_file}"
      end

      def encrypt_json(hash, key: nil)
        return nil if hash.nil?

        encrypt_string(JSON.generate(hash), key: key)
      end

      def decrypt_json(ciphertext, key: nil)
        return {} if ciphertext.blank?

        JSON.parse(decrypt_string(ciphertext, key: key))
      rescue JSON::ParserError => e
        raise DecryptionError, "Invalid JSON payload: #{e.message}"
      end

      def encrypt_string(plaintext, key: nil)
        cipher = OpenSSL::Cipher.new(CIPHER_ALGO)
        cipher.encrypt
        cipher.key = resolve_key(key)
        nonce = cipher.random_iv
        encrypted = cipher.update(plaintext.to_s) + cipher.final
        tag = cipher.auth_tag(TAG_BYTES)
        "#{PREFIX}#{Base64.strict_encode64(nonce + tag + encrypted)}"
      end

      def decrypt_string(encoded, key: nil)
        raise DecryptionError, 'Unsupported ciphertext format' unless encoded.to_s.start_with?(PREFIX)

        blob = Base64.strict_decode64(encoded.delete_prefix(PREFIX))
        raise DecryptionError, 'Ciphertext payload truncated' if blob.bytesize < NONCE_BYTES + TAG_BYTES

        nonce = blob.byteslice(0, NONCE_BYTES)
        tag = blob.byteslice(NONCE_BYTES, TAG_BYTES)
        data = blob.byteslice((NONCE_BYTES + TAG_BYTES)..)

        decipher = OpenSSL::Cipher.new(CIPHER_ALGO)
        decipher.decrypt
        decipher.key = resolve_key(key)
        decipher.iv = nonce
        decipher.auth_tag = tag
        decipher.update(data) + decipher.final
      rescue OpenSSL::Cipher::CipherError, ArgumentError => e
        raise DecryptionError, "Secret decryption failed: #{e.message}"
      end

      def mask(hash)
        (hash || {}).each_with_object({}) do |(k, v), out|
          str = v.to_s
          out[k.to_s] = if str.empty?
                          { configured: false, last4: nil }
                        else
                          { configured: true, last4: str.length >= 4 ? str[-4..] : '****' }
                        end
        end
      end

      def signing_key(env: ENV, production: Rails.env.production?)
        resolve_key(nil, env: env, production: production)
      end

      private

      def resolve_key(explicit_key, env: ENV, production: Rails.env.production?)
        return Digest::SHA256.digest(explicit_key.to_s) if explicit_key.present?

        key_file = env['OMNI_SECRETS_KEY_FILE'].to_s.strip
        return Digest::SHA256.digest(File.read(key_file).strip) if key_file.present? && File.readable?(key_file)

        raw = env['OMNI_SECRETS_KEY'].to_s.strip
        return Digest::SHA256.digest(raw) if raw.present?

        raise ConfigurationError, 'Missing encryption key in production' if production

        fallback = Rails.application.secret_key_base.presence || 'omni-dev-ephemeral-secret-key'
        Digest::SHA256.digest("omni_secret_box:#{fallback}")
      end
    end
  end
end
