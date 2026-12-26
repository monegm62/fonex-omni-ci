# frozen_string_literal: true

module Omni
  # The fixed reasons a bot gives when it hands over. The note keeps the English text, for the public API and
  # exports, and a code that the screen shows in the reader's language (serverCodes.ts).
  module NoteCodes
    CODES = {
      Omni::BotLoop::REASON => 'another_system',
      # Written so by omni-flows (choice.ts) and omni-ai (human_request.py).
      'The customer asked for a person' => 'asked_for_person'
    }.freeze

    def self.attributes(reason) = { 'omni_kind' => 'note', 'omni_notice' => CODES[reason.to_s.strip] }.compact
  end
end
