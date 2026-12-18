# frozen_string_literal: true

module Omni
  # Purges abandoned pre-uploaded ticket clipboard image blobs that were never attached
  # to a ticket within 24 hours (docs/phase-5-design-review.md 🟡 6).
  class PurgeUnattachedUploadsJob < ApplicationJob
    queue_as :monitors_live

    PENDING_PURPOSE = 'ticket_pending_upload'
    STALE_AFTER = 24.hours

    def perform(older_than: STALE_AFTER)
      purged = 0

      stale_pending_blobs_scope(older_than: older_than).find_each do |blob|
        next unless blob.metadata.is_a?(Hash) && blob.metadata['omni_purpose'] == PENDING_PURPOSE

        blob.purge_later
        purged += 1
      end

      purged
    end

    # SQL pre-filter on metadata text so the job never scans unrelated unattached blobs (review 🟡 4).
    def stale_pending_blobs_scope(older_than: STALE_AFTER)
      cutoff = Time.current - older_than
      tbl = ::ActiveStorage::Blob.arel_table
      ::ActiveStorage::Blob
        .unattached
        .where(tbl[:created_at].lt(cutoff))
        .where('active_storage_blobs.metadata LIKE ?', "%\"omni_purpose\":\"#{PENDING_PURPOSE}\"%")
    end
  end
end
