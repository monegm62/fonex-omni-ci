# frozen_string_literal: true

module Omni
  module Privacy
    # Takes a person out of a text that stays: their names become the pseudonym, and every e-mail address and
    # long number is masked by the rules of "Mask personal data".
    class Scrubber
      # A shorter name is too often a word of its own.
      SHORTEST_NAME = 2
      Everything = Struct.new(:resolved_ai_switches)

      def initialize(names:, pseudonym:, numbers: true)
        @pseudonym = pseudonym
        words = names.filter_map { |name| name.to_s.squish.presence }.uniq.select { |name| name.length >= SHORTEST_NAME }
        # The longest first, so that a full name is not left half.
        any = Regexp.union(words.sort_by { |name| -name.length })
        @names = /(?<![[:alnum:]])(?:#{any.source})(?![[:alnum:]])/i if words.any?
        @mask = Omni::PersonalDataMask.new(Everything.new({ mask_personal_data_enabled: true })) if numbers
      end

      def text(value)
        return value if value.blank?

        # Addresses first: a name inside one would be replaced and leave the rest readable.
        out = @mask ? @mask.text(value) : value
        @names ? out.gsub(@names, @pseudonym) : out
      end
    end
  end
end
