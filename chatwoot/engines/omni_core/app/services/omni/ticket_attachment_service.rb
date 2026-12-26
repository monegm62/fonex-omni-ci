# frozen_string_literal: true

module Omni
  # Handles direct ticket file attachments and pre-create clipboard image blob uploads (🟡 6).
  # Pending blobs are tagged with omni_purpose='ticket_pending_upload' and account_id so they
  # cannot be hijacked across workspaces and are purged after 24h if left unattached.
  class TicketAttachmentService
    ALLOWED_IMAGE_TYPES = %w[image/png image/jpeg image/gif image/webp].freeze

    def initialize(account:, user:)
      @account = account
      @user = user
    end

    def upload_pending_image!(upload)
      unless upload.respond_to?(:tempfile) || upload.is_a?(ActionDispatch::Http::UploadedFile)
        raise Omni::TicketService::ValidationError, 'Image file is required'
      end

      blob = ::ActiveStorage::Blob.create_and_upload!(
        io: upload.tempfile,
        filename: File.basename(upload.original_filename.to_s.presence || 'pasted-image.png'),
        content_type: upload.content_type.to_s,
        metadata: {
          omni_purpose: Omni::PurgeUnattachedUploadsJob::PENDING_PURPOSE,
          omni_account_id: @account.id,
          omni_uploaded_by: @user.id
        }
      )

      validate_pending_image_blob!(blob)
      {
        signed_id: blob.signed_id,
        filename: blob.filename.to_s,
        content_type: blob.content_type.to_s,
        byte_size: blob.byte_size.to_i,
        url: Rails.application.routes.url_helpers.rails_blob_path(blob, only_path: true)
      }
    end

    def attach_files!(ticket, uploads)
      Array(uploads).compact_blank.map do |upload|
        unless upload.respond_to?(:tempfile) || upload.is_a?(ActionDispatch::Http::UploadedFile)
          raise Omni::TicketService::ValidationError, 'Attachments must be uploaded files'
        end

        att = ticket.ticket_attachments.new(account: @account)
        att.file.attach(upload)
        att.save!
        att
      end
    end

    def attach_pending_blobs!(ticket, signed_ids)
      Array(signed_ids).compact_blank.uniq.map do |signed_id|
        blob = find_verified_pending_blob!(signed_id.to_s)
        existing = ticket.ticket_attachments.joins(:file_attachment).find_by(active_storage_attachments: { blob_id: blob.id })
        next existing if existing

        att = ticket.ticket_attachments.new(account: @account)
        att.file.attach(blob)
        att.save!
        att
      end
    end

    # Returns the name of the file that is gone.
    def remove_attachment!(ticket, attachment_id)
      att = ticket.ticket_attachments.find(attachment_id)
      file_name = att.filename
      att.file.purge_later if att.file.attached?
      att.destroy!
      file_name
    end

    private

    def validate_pending_image_blob!(blob)
      invalid_mime = !ALLOWED_IMAGE_TYPES.include?(blob.content_type.to_s)
      too_large = blob.byte_size.to_i > Omni::TicketAttachment::MAX_BYTE_SIZE
      return unless invalid_mime || too_large

      blob.purge_later
      msg = too_large ? 'Image exceeds 10 MB limit' : 'Only PNG, JPEG, GIF, and WebP images are allowed'
      raise Omni::TicketService::ValidationError, msg
    end

    def find_verified_pending_blob!(signed_id)
      blob = ::ActiveStorage::Blob.find_signed(signed_id)
      unless blob && blob.metadata.is_a?(Hash) &&
             blob.metadata['omni_purpose'] == Omni::PurgeUnattachedUploadsJob::PENDING_PURPOSE &&
             blob.metadata['omni_account_id'].to_i == @account.id
        raise Omni::TicketService::ValidationError, 'Invalid or unauthorized pending upload token'
      end

      blob
    end
  end
end
