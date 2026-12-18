# frozen_string_literal: true

module Omni
  module Api
    module V1
      class HealthController < BaseController
        skip_before_action :authenticate_oidc_user!, only: %i[show]

        def show
          authenticated = try_authenticate_oidc_user
          payload = Omni::HealthAggregator.new.call(detailed: authenticated)
          http_status = payload[:status] == 'ok' ? :ok : :service_unavailable
          render json: payload, status: http_status
        end
      end
    end
  end
end
