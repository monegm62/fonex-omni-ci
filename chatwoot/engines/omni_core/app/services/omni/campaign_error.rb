# frozen_string_literal: true

module Omni
  # A refusal the screens translate: `code` is stable, the message is for logs and API users.
  class CampaignError < StandardError
    attr_reader :code

    def initialize(message, code: nil)
      super(message)
      @code = code
    end
  end
end
