# frozen_string_literal: true

module Omni
  module PublicApi
    # A refusal the caller of the public API reads: a stable code, a plain message, the fields that are wrong.
    class Error < StandardError
      attr_reader :code, :status, :details

      def initialize(code, message, status:, details: nil)
        super(message)
        @code = code
        @status = status
        @details = details
      end

      def self.invalid(field, code)
        new('invalid_request', 'Some fields are not valid', status: :unprocessable_entity, details: [{ field: field.to_s, code: code }])
      end
    end
  end
end
