# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Everyone gets the basic status; only the installation owner receives the backend
      # services, versions and worker queue latency (security review finding 16).
      class HealthController < BaseController
        skip_before_action :authenticate_oidc_user!, only: %i[show]

        def show
          authenticated = try_authenticate_oidc_user
          payload = Omni::HealthAggregator.new.call(detailed: authenticated && Omni::Installation.owner?(current_omni_user))
          http_status = payload[:status] == 'ok' ? :ok : :service_unavailable
          render json: payload, status: http_status
        end
      end
    end
  end
end
