# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 S2: the public page behind an invitation link. The token is in the body, never in the
      # address, and every dead token gets the same 410. Throttled per IP in Omni::RackAttack.
      class InvitationLinksController < BaseController
        skip_before_action :authenticate_oidc_user!
        before_action { response.set_header('Cache-Control', 'no-store') }

        def look
          render json: { account: link.account? }
        end

        def open
          render json: { email: link.open!(params[:password]) }
        end

        private

        def link
          Omni::InvitationLink.new(params[:token].to_s, request: request)
        end
      end
    end
  end
end
