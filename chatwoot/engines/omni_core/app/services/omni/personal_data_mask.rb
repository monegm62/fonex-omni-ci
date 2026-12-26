# frozen_string_literal: true

module Omni
  # The workspace's switches "Mask personal data" and "Mask card numbers", for what leaves through the
  # public API and the webhooks. The rules follow omni-ai (app/privacy/masking.py), but simpler and
  # stricter: when unsure it masks, and there is no way back to the value.
  class PersonalDataMask
    HIDDEN = '••••'
    # One character for one character, so a match is the same span in the original text.
    PLAIN = '٠١٢٣٤٥٦٧٨٩'.chars.zip('0123456789'.chars)
                        .concat('۰۱۲۳۴۵۶۷۸۹'.chars.zip('0123456789'.chars))
                        .concat("\u00A0\u2007\u2009\u202F\u200B\u200C\u200D\u200E\u200F\uFEFF".chars.map { |char| [char, ' '] })
                        .concat("\u2010\u2011\u2012\u2013\u2014\u2212".chars.map { |char| [char, '-'] })
                        .to_h.freeze
    UNUSUAL = /[#{PLAIN.keys.join}]/
    EMAIL = /[^\s@<>(),;:"]{1,64}@[^\s@<>(),;:"]{1,190}/
    NUMBER = /\+?\(?\d(?:[ .()\-]{0,3}\d){7,}/
    DATE = /\A\d{4}-\d{2}-\d{2}(?: \d{1,2})?\z/
    CARD_DIGITS = (13..19)
    # The most groups a card is written in. It also keeps a text full of digits cheap to read.
    CARD_GROUPS = 6

    def initialize(setting)
      switches = setting.resolved_ai_switches
      @personal = switches[:mask_personal_data_enabled]
      @cards = switches[:mask_card_numbers_enabled]
    end

    def personal?
      @personal
    end

    def text(value)
      return value if value.blank? || !(@personal || @cards)

      out = value.to_s.dup
      spans(out.gsub(UNUSUAL, PLAIN)).sort.reverse_each { |from, to, label| out[from...to] = label }
      out
    end

    def email(value)
      @personal && value.present? ? HIDDEN : value
    end

    # Two digits tell two numbers apart on a screen and leave too many others to guess.
    def phone(value)
      @personal && value.present? ? "#{HIDDEN}#{value.to_s.gsub(/\D/, '').last(2)}" : value
    end

    # A value of a custom field.
    def value(item)
      case item
      when String then text(item)
      when Array then item.map { |one| value(one) }
      when Hash then item.transform_values { |one| value(one) }
      # A custom field of the type "number" is stored as 15550100042.0
      when Numeric then text(item.to_i.to_s) == item.to_i.to_s ? item : HIDDEN
      else item
      end
    end

    private

    def spans(plain)
      return card_spans(plain) unless @personal

      emails = matches(plain, EMAIL).map { |match| [match.begin(0), match.end(0), '[email]'] }
      numbers = matches(plain, NUMBER).reject { |match| DATE.match?(match[0]) }.map { |match| [match.begin(0), match.end(0), '[number]'] }
      emails + numbers.reject { |from, to, _| emails.any? { |start, stop, _| from < stop && start < to } }
    end

    def matches(plain, pattern)
      plain.to_enum(:scan, pattern).map { Regexp.last_match }
    end

    def card_spans(plain)
      matches(plain, NUMBER).flat_map do |run|
        groups = matches(run[0], /\d+/).map { |group| [run.begin(0) + group.begin(0), run.begin(0) + group.end(0), group[0]] }
        cards_in(groups)
      end
    end

    # A card may stand between other numbers: from each group on, the longest run that reads as one.
    def cards_in(groups)
      found = []
      index = 0
      while index < groups.size
        # Cards start with 2 to 6.
        most = groups[index][2].match?(/\A[2-6]/) ? [groups.size - index, CARD_GROUPS].min : 0
        size = most.downto(1).find { |count| card?(groups[index, count].map(&:last)) }
        found << [groups[index][0], groups[index + size - 1][1], '[card]'] if size
        index += size || 1
      end
      found
    end

    def card?(parts)
      digits = parts.join
      return false unless CARD_DIGITS.cover?(digits.size)

      written_as_card = parts.size >= 3 && parts[0..-2].all? { |part| part.size == 4 } && digits.match?(/\A[3-6]/)
      written_as_card || luhn?(digits)
    end

    def luhn?(digits)
      sum = 0
      digits.bytes.reverse_each.with_index do |byte, index|
        value = index.odd? ? (byte - 48) * 2 : byte - 48
        sum += value > 9 ? value - 9 : value
      end
      (sum % 10).zero?
    end
  end
end
