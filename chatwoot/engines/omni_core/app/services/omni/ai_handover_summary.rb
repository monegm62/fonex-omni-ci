# frozen_string_literal: true

module Omni
  # The handover summary omni-ai sends with an AI Agent's handover (Phase 7
  # S7, owner idea 1): `{intent, ids, tried, language}`. Only short text is
  # kept; the note text uses the reference words "Conversation Summary",
  # "Intent" and "Language", and lists ids and tools without a heading (their
  # wording is an open question). The structured summary rides on the note's
  # content_attributes so the inbox can render it later.
  module AiHandoverSummary
    INTENT_CHARS = 200
    ITEM_CHARS = 64
    MAX_ITEMS = 10
    LANGUAGE = /\A[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}\z/

    module_function

    # Returns the cleaned summary, or nil when nothing usable was sent.
    def clean(raw)
      raw = raw.to_unsafe_h if raw.respond_to?(:to_unsafe_h)
      return nil unless raw.is_a?(Hash)

      raw = raw.stringify_keys
      summary = { 'intent' => text(raw['intent'], INTENT_CHARS), 'ids' => items(raw['ids']),
                  'tried' => items(raw['tried']), 'language' => language(raw['language']) }
      empty = summary['intent'].nil? && summary['ids'].empty? && summary['tried'].empty? && summary['language'].nil?
      empty ? nil : summary
    end

    def note_text(summary)
      lines = ['Conversation Summary']
      lines << "Intent: #{summary['intent']}" if summary['intent']
      lines << "Language: #{summary['language']}" if summary['language']
      lines << summary['ids'].join(', ') if summary['ids'].any?
      lines << summary['tried'].join(', ') if summary['tried'].any?
      lines.join("\n")
    end

    def text(value, limit)
      return nil unless value.is_a?(String)

      value.squish.first(limit).presence
    end

    def items(value)
      return [] unless value.is_a?(Array)

      value.filter_map { |item| text(item, ITEM_CHARS) }.uniq.first(MAX_ITEMS)
    end

    def language(value)
      value.is_a?(String) && value.match?(LANGUAGE) ? value : nil
    end
  end
end
