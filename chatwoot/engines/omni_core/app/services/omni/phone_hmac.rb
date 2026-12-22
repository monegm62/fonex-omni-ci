# frozen_string_literal: true

require 'openssl'

module Omni
  # HMAC-SHA256 hashing and display masking for WhatsApp phone numbers and BSUIDs.
  # Keys are derived from Omni::SecretBox.signing_key with separate domain labels
  # so the raw encryption key is never reused for hashing.
  module PhoneHmac
    PHONE_LABEL = 'omni:phone_hmac:v1'
    BSUID_LABEL = 'omni:bsuid_hmac:v1'

    class << self
      def for_phone(value)
        normalized = normalize_phone_input(value)
        return nil if normalized.nil?

        OpenSSL::HMAC.hexdigest('SHA256', derived_key(PHONE_LABEL), normalized)
      end

      def for_bsuid(value)
        normalized = value.to_s.strip
        return nil if normalized.empty?

        OpenSSL::HMAC.hexdigest('SHA256', derived_key(BSUID_LABEL), normalized)
      end

      def mask(value)
        raw = value.to_s.strip
        digits = raw.gsub(/\D/, '')
        return nil if digits.empty?
        return '••••' if digits.length <= 4
        return "#{digits[0, 2]}••••#{digits[-2..]}" if digits.length <= 8

        if raw.start_with?('+') && digits.length >= 10
          "+#{digits[0, 2]} #{digits[2, 2]} •••• #{digits[-4..]}"
        else
          "#{digits[0, 2]} •••• #{digits[-4..]}"
        end
      end

      def last4(value)
        digits = value.to_s.gsub(/\D/, '')
        return nil if digits.empty?

        "…#{digits[-4..]}"
      end

      private

      def normalize_phone_input(value)
        cleaned = value.to_s.gsub(/[\s\-().]/, '')
        return nil if cleaned.empty?

        cleaned.match?(/\A\d+\z/) ? "+#{cleaned}" : cleaned
      end

      def derived_key(label)
        base = Omni::SecretBox.signing_key
        @key_cache ||= {}
        cached = @key_cache[label]
        return cached[1] if cached && cached[0] == base

        key = OpenSSL::HMAC.digest('SHA256', base, label)
        @key_cache[label] = [base, key]
        key
      end
    end
  end
end
