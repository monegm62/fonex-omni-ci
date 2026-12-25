# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Service-to-service API for omni-ai (Phase 7). Never proxied to
      # browsers; every call needs a valid Omni::ServiceToken from omni-ai.
      # The token's account_id is the only workspace the call may touch.
      class BaseController < ActionController::API
        before_action :authenticate_service!
        before_action :require_active_workspace!

        rescue_from ActiveRecord::RecordNotFound do
          render json: { error: 'not_found' }, status: :not_found
        end

        private

        attr_reader :service_account_id, :service_issuer

        def allowed_issuers
          %w[omni-ai]
        end

        # omni-ai and omni-flows do nothing for a suspended or closed company, and let nobody of it in.
        def require_active_workspace!
          return if Omni::CompanyStatus.active?(service_account_id)

          render json: { error: 'workspace_suspended' }, status: :not_found
        end

        def authenticate_service!
          token = request.headers['Authorization'].to_s.delete_prefix('Bearer ').strip
          issuer = Omni::ServiceToken.claimed_issuer(token)
          raise Omni::ServiceToken::Error, 'Service issuer not permitted on this endpoint' unless allowed_issuers.include?(issuer)

          claims = Omni::ServiceToken.verify(token, issuer: issuer)
          @service_issuer = issuer
          @service_account_id = claims['account_id']
        rescue Omni::ServiceToken::Error => e
          render json: { error: 'unauthorized', message: e.message }, status: :unauthorized
        end
      end
    end
  end
end
