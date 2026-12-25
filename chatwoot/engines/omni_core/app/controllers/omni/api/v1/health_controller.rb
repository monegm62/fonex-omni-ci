# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 B3: everyone gets basic status; ONLY an Admin receives backend
      # services, versions, and worker queue latency.
      class HealthController < BaseController
        skip_before_action :authenticate_oidc_user!, only: %i[show]

        def show
          authenticated = try_authenticate_oidc_user
          is_admin = authenticated && Omni::Rbac.at_least?(current_workspace_role, 'admin')
          payload = Omni::HealthAggregator.new.call(detailed: is_admin)
          http_status = payload[:status] == 'ok' ? :ok : :service_unavailable
          render json: payload, status: http_status
        end
      end
    end
  end
end
