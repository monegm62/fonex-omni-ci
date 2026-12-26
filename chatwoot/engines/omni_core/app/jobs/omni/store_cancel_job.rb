# frozen_string_literal: true

module Omni
  # Cancels what waits to be sent, in batches: all of a workspace's (the Admin's button), or one deleted
  # store's, whose rows are then removed.
  class StoreCancelJob < ApplicationJob
    # Above the queue of the messages it cancels, or it would wait behind them.
    queue_as :campaigns

    BATCH = 1_000

    def perform(account_id, connection_id = nil)
      events = Omni::StoreEvent.where(account_id: account_id)
      events = events.where(store_connection_id: connection_id) if connection_id
      reason = connection_id ? 'store_removed' : 'cancelled_by_admin'
      cancel_queued(account_id, events, reason)
      events.where(status: %w[received waiting]).in_batches(of: BATCH)
            .update_all(status: 'skipped', reason: reason, updated_at: Time.current)
      remove(account_id, connection_id, events) if connection_id
    end

    private

    def cancel_queued(account_id, events, reason)
      loop do
        ids = events.where(recipient_id: Omni::StoreEvent.waiting_recipients(account_id)).limit(BATCH).pluck(:id, :recipient_id)
        break if ids.empty?

        cancelled = Omni::CampaignRecipient.where(id: ids.map(&:last), status: 'pending')
                                           .update_all(status: 'cancelled', updated_at: Time.current)
        break if cancelled.zero?

        Omni::StoreEvent.where(id: ids.map(&:first)).update_all(status: 'skipped', reason: reason, updated_at: Time.current)
      end
    end

    def remove(account_id, connection_id, events)
      events.in_batches(of: BATCH) do |batch|
        Omni::StoreEvent.forget!(batch)
        batch.delete_all
      end
      Omni::StoreConnection.where(account_id: account_id, id: connection_id).where.not(removed_at: nil).delete_all
    end
  end
end
