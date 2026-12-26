# frozen_string_literal: true

module Omni
  # A file whose message is deleted already. It goes after the transaction, so it is never lost while its message
  # stays; and one the storage does not give up stays here and is tried again, without stopping its company.
  class LeftFile < ApplicationRecord
    self.table_name = 'omni.left_files'
    self.primary_key = 'blob_id'

    # A storage that is down is not asked for every file.
    FAILURES = 3
    LIMIT = 500

    # Inside the transaction that deletes the records.
    def self.leave!(account_id, record_type, record_ids)
      attachments = ::ActiveStorage::Attachment.where(record_type: record_type, record_id: record_ids)
      blob_ids = attachments.distinct.pluck(:blob_id)
      attachments.delete_all
      blob_ids -= ::ActiveStorage::Attachment.where(blob_id: blob_ids).distinct.pluck(:blob_id)
      insert_all(blob_ids.map { |id| { blob_id: id, account_id: account_id, created_at: Time.current } }) if blob_ids.any?
    end

    def self.sweep(scope = all)
      failures = 0
      scope.order(:attempts, :blob_id).limit(LIMIT).each do |file|
        failures += 1 unless file.remove
        break if failures >= FAILURES
      end
    end

    def remove
      blob = ::ActiveStorage::Blob.find_by(id: blob_id)
      # Somebody forwarded it meanwhile.
      if blob && !::ActiveStorage::Attachment.exists?(blob_id: blob_id)
        Omni::Privacy::Files.remove_file!(blob)
        ::ActiveStorage::Blob.where(id: blob_id).delete_all
      end
      delete
      true
    rescue StandardError => e
      Rails.logger.error("[Omni::LeftFile] file #{blob_id} of company #{account_id} could not be deleted: #{e.class}")
      self.class.where(blob_id: blob_id).update_all('attempts = attempts + 1')
      false
    end
  end
end
