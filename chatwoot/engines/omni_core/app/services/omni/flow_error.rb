# frozen_string_literal: true

module Omni
  # A refusal to omni-flows: answered as {error, message}, and nothing is kept (Phase 8 S5).
  class FlowError < StandardError
    attr_reader :code, :status

    def initialize(code, message, status: :unprocessable_entity)
      super(message)
      @code = code
      @status = status
    end
  end
end
