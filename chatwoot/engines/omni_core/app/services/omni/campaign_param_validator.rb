# frozen_string_literal: true

module Omni
  # Validates WhatsApp template parameter values against Meta's formatting rules:
  # no newline, carriage return, tab, or more than 4 consecutive spaces; length limits.
  module CampaignParamValidator
    INVALID_BODY_CHARS = /[\r\n\t]| {5,}/
    MAX_BODY_PARAM_LENGTH = 1024
    MAX_HEADER_TEXT_PARAM_LENGTH = 60

    class << self
      def valid_body_values?(values)
        Array(values).all? do |value|
          str = value.to_s
          str.length <= MAX_BODY_PARAM_LENGTH && !INVALID_BODY_CHARS.match?(str)
        end
      end

      def valid_header_text?(value)
        str = value.to_s
        str.length <= MAX_HEADER_TEXT_PARAM_LENGTH && valid_body_values?([str])
      end
    end
  end
end
