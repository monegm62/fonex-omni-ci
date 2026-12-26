# frozen_string_literal: true

module Omni
  module Privacy
    # Deletes attached files at once, not in a job: a request is complete only when the files are gone. The file
    # goes first, then its row, so that a run that stops half way still finds what is left. A file that another
    # record also uses stays.
    module Files
      module_function

      def delete!(record_type, record_ids)
        ::ActiveStorage::Attachment.where(record_type: record_type, record_id: record_ids).includes(:blob).to_a.each do |attachment|
          blob = attachment.blob
          alone = blob && !::ActiveStorage::Attachment.where(blob_id: blob.id).where.not(id: attachment.id).exists?
          remove_file!(blob) if alone
          ::ActiveStorage::Attachment.where(id: attachment.id).delete_all
          ::ActiveStorage::Blob.where(id: blob.id).delete_all if alone
        end
      rescue ActiveRecord::ActiveRecordError
        raise
      rescue StandardError => e
        Rails.logger.error("[Omni::Privacy::Files] a file could not be deleted: #{e.class}")
        raise Unfinished.new('storage', 'unreachable')
      end

      # Smaller copies and preview pictures are files of their own.
      def remove_file!(blob)
        variants = ::ActiveStorage::VariantRecord.where(blob_id: blob.id)
        delete!('ActiveStorage::VariantRecord', variants.ids)
        variants.delete_all
        delete!('ActiveStorage::Blob', [blob.id])
        blob.delete
      end
    end
  end
end
