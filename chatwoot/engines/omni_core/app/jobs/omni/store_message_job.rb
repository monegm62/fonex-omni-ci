# frozen_string_literal: true

module Omni
  # One store message. The argument is the recipient's id only.
  class StoreMessageJob < ApplicationJob
    queue_as :store_events

    def perform(recipient_id)
      Omni::StoreEvents::MessageDispatcher.new(recipient_id).call
    end
  end
end
