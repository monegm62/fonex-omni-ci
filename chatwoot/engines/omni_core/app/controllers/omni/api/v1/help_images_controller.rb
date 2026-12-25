# frozen_string_literal: true

module Omni
  module Api
    module V1
      # An <img> sends no Bearer header: the signed token in the address is the authority.
      # Known limit: so the address of a picture in a team-only article opens for anyone who has it.
      class HelpImagesController < ActionController::API
        def show
          account_id, blob_id = Omni::HelpHtml.image_ids(params[:token])
          blob = blob_id && ActiveStorage::Blob.find_by(id: blob_id)
          return head(:not_found) unless blob && blob.metadata['omni_account_id'] == account_id

          response.set_header('X-Content-Type-Options', 'nosniff')
          response.set_header('Content-Security-Policy', "default-src 'none'")
          expires_in 1.day, public: true
          send_data blob.download, type: blob.content_type, disposition: 'inline', filename: blob.filename.to_s
        end
      end
    end
  end
end
