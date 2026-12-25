# frozen_string_literal: true

module Omni
  # Ruby mirror of Phase 6's PostgreSQL analytics.normalize_arabic_text function
  # (20261220000003_add_reports_indexes_and_arabic_fts.rb) so keyword matching runs
  # without per-message DB round-trips while remaining identical to Phase 6 FTS.
  module ArabicNormalizer
    DIACRITICS_AND_TATWEEL = /[\u064B-\u065F\u0670\u0640]/
    LEADING_AL = /(^|[[:space:]])ال/
    FROM_CHARS = 'أإآٱىةؤئ'
    TO_CHARS = 'اااايهوي'

    # Emoji and punctuation around a keyword; never inside it, so a sentence stays a sentence.
    EDGE_SYMBOLS = /\A[^\p{L}\p{N}]+|[^\p{L}\p{N}]+\z/

    # For stop keywords, on both sides of the comparison. normalize mirrors the database and keeps one
    # leading al- of "الإلغاء", because "إلغاء" itself starts with those two letters once folded.
    def self.keyword(input)
      word = input.to_s.gsub(EDGE_SYMBOLS, '')
      # An emoji-only keyword (a stop sign) has nothing else to compare; punctuation alone stays empty.
      word = input.to_s.gsub(/[\p{P}\p{Space}\uFE0F]/, '') if word.empty?
      normalize(word).delete_prefix('ال')
    end

    def self.normalize(input)
      input.to_s
           .gsub(DIACRITICS_AND_TATWEEL, '')
           .tr(FROM_CHARS, TO_CHARS)
           .downcase
           .gsub(LEADING_AL, '\1')
           .strip
    end
  end
end
