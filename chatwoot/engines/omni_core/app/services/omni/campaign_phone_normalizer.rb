# frozen_string_literal: true

module Omni
  # Normalizes phone numbers to strict E.164 using the workspace default country.
  # Converts Arabic-Indic and Persian digits and strips formatting/bidi characters.
  # (Whatsapp::PhoneNumberNormalizationService only handles BR/AR/MX inbox lookup variants.)
  module CampaignPhoneNormalizer
    ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'
    PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹'
    ASCII_DIGITS = '0123456789'
    STRIP_REGEX = /[\s\-().\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/

    class << self
      def to_ascii_digits(value)
        value.to_s.tr(ARABIC_DIGITS, ASCII_DIGITS).tr(PERSIAN_DIGITS, ASCII_DIGITS)
      end

      def normalize(value, default_country: 'EG')
        cleaned = to_ascii_digits(value).gsub(STRIP_REGEX, '')
        return nil if cleaned.empty?

        cleaned = "+#{cleaned.delete_prefix('00')}" if cleaned.start_with?('00')
        country = default_country.to_s.upcase.presence || 'EG'

        parsed = TelephoneNumber.parse(cleaned, country)
        return parsed.e164_number if parsed.valid?

        if cleaned.match?(/\A[1-9]\d{9,14}\z/)
          intl = TelephoneNumber.parse("+#{cleaned}")
          return intl.e164_number if intl.valid?
        end

        nil
      end
    end
  end
end
