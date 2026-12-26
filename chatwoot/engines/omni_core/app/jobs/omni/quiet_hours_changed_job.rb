# frozen_string_literal: true

module Omni
  # Quiet hours or the time zone changed: the store messages they hold ask again when they may leave.
  # Campaigns need nothing: the watchdog looks at the hours every minute.
  class QuietHoursChangedJob < ApplicationJob
    queue_as :store_events

    BATCH = 1_000

    def perform(account_id)
      waiting = Omni::StoreEvent.where(account_id: account_id, status: 'waiting', reason: 'quiet_hours')
      ask_again(waiting, :id, Omni::StoreEventJob)
      queued = Omni::StoreEvent.where(account_id: account_id, recipient_id: Omni::StoreEvent.waiting_recipients(account_id))
      ask_again(queued.where.not(held_since: nil), :recipient_id, Omni::StoreMessageJob)
    end

    private

    def ask_again(events, column, job)
      events.in_batches(of: BATCH) { |batch| ActiveJob.perform_all_later(batch.pluck(column).map { |id| job.new(id) }) }
    end
  end
end
