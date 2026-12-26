# frozen_string_literal: true

module Omni
  # Action Cable writes whole frames and channel identifiers to the log. Both can hold a sign-in token.
  module CableLogFilter
    TOKEN = /eyJ[\w-]+\.[\w-]+\.[\w-]*/

    private

    def log(type, message, &)
      super(type, message.is_a?(String) ? message.gsub(TOKEN, '[FILTERED]') : message, &)
    end
  end
end
