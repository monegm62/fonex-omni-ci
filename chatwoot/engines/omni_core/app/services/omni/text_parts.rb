# frozen_string_literal: true

module Omni
  # A text cut into parts a channel takes: after a paragraph, a line, a sentence or a word, in that order.
  module TextParts
    BREAKS = [/\n{2,}/, /\n/, /(?<=[.!?؟…])\s+/, /\s+/].freeze

    module_function

    # by: :length (characters) or :bytesize; an Arabic letter is two bytes.
    def split(text, limit:, by: :length)
      parts = []
      rest = text.to_s.strip
      while rest.public_send(by) > limit
        head = by == :length ? rest[0, limit] : rest.byteslice(0, limit).scrub('')
        cut = cut_at(head)
        parts << rest[0, cut].rstrip
        rest = rest[cut..].lstrip
      end
      parts << rest
    end

    # Not in the first third: many short parts would read worse than one cut sentence.
    def cut_at(head)
      BREAKS.each do |pattern|
        return Regexp.last_match.end(0) if head.rindex(pattern) && Regexp.last_match.end(0) > head.length / 3
      end
      head.length
    end
  end
end
