# frozen_string_literal: true

module Omni
  # A reply queued just before its company was suspended: say that it did not go, and why.
  module UnsentReply
    REASON = 'Account Suspended'

    def self.mark!(message)
      return unless message.outgoing? || message.template?
      return if message.private? || message.source_id.present?
      # The widget shows the message without any sending.
      return if %w[Channel::WebWidget Channel::Api].include?(message.inbox.channel_type)

      Messages::StatusUpdateService.new(message, 'failed', REASON).perform
    end
  end
end
