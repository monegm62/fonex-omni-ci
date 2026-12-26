# frozen_string_literal: true

module Omni
  module CommentRules
    # Whole words only, with Arabic spellings and digits folded together. A phrase matches
    # when its words stand next to each other.
    module KeywordMatch
      ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'
      LATIN_DIGITS = '01234567890123456789'

      module_function

      def any?(keywords, text)
        return true if keywords.blank?

        words = tokens(text)
        keywords.any? do |keyword|
          wanted = tokens(keyword)
          wanted.any? && words.each_cons(wanted.size).include?(wanted)
        end
      end

      def tokens(text)
        # Marks go first: tashkeel must not split a word.
        plain = text.to_s.gsub(Omni::ArabicNormalizer::DIACRITICS_AND_TATWEEL, '').tr(ARABIC_DIGITS, LATIN_DIGITS)
        plain.scan(/[\p{L}\p{M}\p{N}]+/).map { |word| Omni::ArabicNormalizer.keyword(word) }.reject(&:empty?)
      end
    end
  end
end
