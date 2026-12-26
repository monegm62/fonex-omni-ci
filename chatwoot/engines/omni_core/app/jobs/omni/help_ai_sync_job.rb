# frozen_string_literal: true

module Omni
  # Tells omni-ai to read the help articles again; omni-ai does nothing when the switch is Off.
  class HelpAiSyncJob < ApplicationJob
    queue_as :omni_ai

    retry_on Omni::AiServiceClient::Error, wait: :polynomially_longer, attempts: 10

    def perform(account_id)
      Omni::AiServiceClient.new.help_articles_changed(account_id: account_id)
    end
  end
end
