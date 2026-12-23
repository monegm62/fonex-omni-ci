# frozen_string_literal: true

module Omni
  class TicketAttachment < ApplicationRecord
    self.table_name = 'omni.ticket_attachments'

    MAX_BYTE_SIZE = 10.megabytes
    ALLOWED_CONTENT_TYPES = %w[
      image/png image/jpeg image/gif image/webp
      application/pdf text/plain text/csv
      application/msword
      application/vnd.ms-excel
      application/vnd.openxmlformats-officedocument.wordprocessingml.document
      application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
    ].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :ticket, class_name: 'Omni::Ticket', inverse_of: :ticket_attachments

    has_one_attached :file

    before_validation :sync_metadata_from_blob

    validates :filename, presence: true, length: { maximum: 255 }
    validate :validate_attached_blob

    def download_url
      return nil unless file.attached?

      Rails.application.routes.url_helpers.rails_blob_path(file, only_path: true)
    rescue StandardError
      nil
    end

    private

    def sync_metadata_from_blob
      return unless file.attached?

      blob = file.blob
      self.filename = blob.filename.to_s.truncate(255)
      self.content_type = blob.content_type.to_s
      self.byte_size = blob.byte_size.to_i
    end

    # Validates the actual stored ActiveStorage blob (not client-declared headers/params) (🟠 3).
    def validate_attached_blob
      unless file.attached?
        errors.add(:file, 'must be attached')
        return
      end

      blob = file.blob
      errors.add(:content_type, 'is not an allowed attachment MIME type') unless ALLOWED_CONTENT_TYPES.include?(blob.content_type.to_s)
      return unless blob.byte_size.to_i > MAX_BYTE_SIZE

      errors.add(:byte_size, "must be at most #{MAX_BYTE_SIZE} bytes (10 MB)")
    end
  end
end
