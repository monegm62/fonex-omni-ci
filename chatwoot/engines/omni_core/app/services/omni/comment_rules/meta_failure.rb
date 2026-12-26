# frozen_string_literal: true

module Omni
  module CommentRules
    # What a refusal by Meta means for a rule (developers.facebook.com, Messenger error codes and
    # Graph API rate limiting). :pause stops the rule, :retry waits, :failed drops this comment
    # only, :unknown means Meta may have sent it, so it is never sent again.
    module MetaFailure
      # [code, subcode]: page restricted, business blocked, Instagram access off, abuse warning.
      PAUSE_PAIRS = [[10, 1_893_063], [100, 2_534_029], [200, 2_534_041], [613, 2_018_338]].freeze
      # Token, blocked for policy, commerce messaging off, missing permission.
      PAUSE_CODES = [10, 190, 200, 368, 2022].freeze
      # 80001 and 80002 are the limits of a Page and of an Instagram account.
      RATE_CODES = [4, 17, 32, 613, 80_001, 80_002, 80_006].freeze
      # Meta's own "unexpected error": the message may have gone out.
      UNKNOWN_CODES = [1, 2].freeze
      # "Outside the window" and "not available right now" are about this person, not the page.
      PERSON_SUBCODES = [2_018_278, 2_018_065, 2_018_108, 2_534_022, 1_545_041].freeze

      module_function

      def classify(error)
        code = error.code
        subcode = error.subcode
        return :unknown if code.nil? || UNKNOWN_CODES.include?(code)
        return :pause if PAUSE_PAIRS.include?([code, subcode])
        return :failed if PERSON_SUBCODES.include?(subcode)
        return :retry if RATE_CODES.include?(code)

        PAUSE_CODES.include?(code) ? :pause : :failed
      end
    end
  end
end
