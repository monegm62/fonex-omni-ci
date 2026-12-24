# frozen_string_literal: true

module Omni
  # Posts one SYSTEM_EVENT to omni-flows. Safe to retry: omni-flows starts no second run for an event_id.
  class FlowEventJob < ApplicationJob
    queue_as :omni_ai

    retry_on Omni::FlowsClient::Error, wait: :polynomially_longer, attempts: 5

    def perform(account_id, body)
      Omni::FlowsClient.new.event(account_id: account_id, body: body)
    end
  end
end
