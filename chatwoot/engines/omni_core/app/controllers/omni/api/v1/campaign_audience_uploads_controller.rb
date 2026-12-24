# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CampaignAudienceUploadsController < BaseController
        before_action -> { require_role!('admin') }

        rescue_from Omni::CampaignCsvParser::Error do |e|
          render json: { error: e.error_key, code: e.error_key, message: e.message }, status: :unprocessable_entity
        end

        def create
          cfg = Omni::ChannelConfig.for_account(current_workspace.id).find(params[:channel_id])
          file = params[:file]
          result = Omni::CampaignAudienceService.new(
            account: current_workspace, user: current_omni_user, channel_config: cfg,
            file: file, consent: consent_param, request: request
          ).call
          render json: result, status: :created
        ensure
          cleanup_uploaded_tempfile(file)
        end

        private

        # A JSON string, or multipart fields consent[source], consent[given_at], ...
        def consent_param
          consent = params[:consent]
          return consent unless consent.respond_to?(:permit)

          consent.permit(:source, :wording, :evidence_ref, :given_at).to_h
        end

        def cleanup_uploaded_tempfile(file)
          return unless file.respond_to?(:tempfile) && file.tempfile

          file.tempfile.close
          path = file.tempfile.path
          File.unlink(path) if path.present? && File.exist?(path)
        rescue Errno::ENOENT, IOError
          nil
        end
      end
    end
  end
end
