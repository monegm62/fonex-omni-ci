# frozen_string_literal: true

module Omni
  # Picks up events whose job was lost, ends sends that can no longer go, finishes removing deleted stores and
  # deletes old rows. Every step takes a bounded batch, on an index.
  class StoreEventSweepJob < ApplicationJob
    queue_as :store_events

    # An event is queued again at most once in this long.
    LOST_AFTER = 30.minutes
    LIMIT = 5_000
    # Batches of 5,000 a run: 500,000 rows every five minutes.
    DELETE_BATCHES = 100

    def perform
      # The cron queue is above customers' messages; the work belongs below them.
      return self.class.perform_later if queue_name.to_s != 'store_events'

      retry_lost
      end_stuck_campaigns
      finish_removals
      Omni::StoreEvent.delete_older_than!(Omni::StoreEvent::KEEP, batches: DELETE_BATCHES)
      delete_old_campaigns
    end

    private

    def retry_lost
      untouched = Omni::StoreEvent.where(updated_at: ..LOST_AFTER.ago)
      [untouched.where(status: 'received'), untouched.where(status: 'waiting', due_at: ..LOST_AFTER.ago)].each do |scope|
        give_up = scope.where(created_at: ..Omni::StoreEvents::Limits::GIVE_UP.ago)
        give_up.where(id: give_up.limit(LIMIT).select(:id)).update_all(status: 'failed', reason: 'error', updated_at: Time.current)
        ids = scope.order(:updated_at).limit(LIMIT).pluck(:id)
        Omni::StoreEvent.where(id: ids).update_all(updated_at: Time.current)
        ids.each { |id| Omni::StoreEventJob.perform_later(id) }
      end
    end

    def finish_removals
      Omni::StoreConnection.where.not(removed_at: nil).where(removed_at: ..LOST_AFTER.ago).limit(100)
                           .pluck(:account_id, :id).each { |account_id, id| Omni::StoreCancelJob.perform_later(account_id, id) }
    end

    # The daily limit is waited out. Any other pause has no screen to resume it from, and what waits in it
    # must not go out days later.
    def end_stuck_campaigns
      stuck = Omni::Campaign.where(status: 'paused', origin: 'store_event').where.not(pause_reason: 'daily_limit')
      stuck.find_each do |campaign|
        campaign.recipients.where(status: 'pending').update_all(status: 'cancelled', updated_at: Time.current)
        campaign.update!(status: 'cancelled', cancelled_at: Time.current)
      end
    end

    # Their events are gone by now, and with them any use for them.
    def delete_old_campaigns
      finished = Omni::Campaign.where(origin: 'store_event', status: %w[completed cancelled failed])
                               .where(updated_at: ..(Omni::StoreEvent::KEEP + 1.day).ago)
      DELETE_BATCHES.times do
        ids = finished.order(:updated_at).limit(100).pluck(:id)
        break if ids.empty?

        Omni::CampaignRecipient.where(campaign_id: ids).in_batches(of: Omni::StoreEvent::DELETE_BATCH).delete_all
        Omni::Campaign.where(id: ids).delete_all
      end
    end
  end
end
