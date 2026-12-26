# frozen_string_literal: true

module Omni
  # Messages no bot may answer, whoever would be next (Omni::InboundDispatcher).
  module AutomationGate
    module_function

    def open?(message)
      return false unless Omni::CompanyStatus.active?(message.account_id)
      # Meta's "standby": another app holds the chat and Meta refuses our answers.
      return false if message.content_attributes['omni_standby']
      # A stop, or the answer to our question about it: a bot must not talk on.
      return false if Omni::CampaignKeywordOptOutHandler.stop_message?(message)

      !(message.incoming? && Omni::BotLoop.stop!(message))
    end
  end
end
