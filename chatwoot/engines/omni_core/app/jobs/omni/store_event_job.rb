# frozen_string_literal: true

module Omni
  # Works on one stored store event. The argument is its id only. Its queue is below the queues of
  # customers' own messages, so a burst from a store never delays them.
  class StoreEventJob < ApplicationJob
    queue_as :store_events

    def perform(event_id)
      event = Omni::StoreEvent.find_by(id: event_id)
      Omni::StoreEvents::Processor.new(event).call if event
    rescue StandardError
      Omni::StoreEvent.note_failure!(event_id)
      raise
    end
  end
end
