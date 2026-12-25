# frozen_string_literal: true

module Omni
  module Api
    module V1
      class AuthController < BaseController
        self.actions_without_workspace = %w[logout].freeze

        def logout
          Omni::AuditLog.record!(
            action: 'auth.logout',
            actor_user_id: current_omni_user.id,
            account_id: current_workspace&.id,
            target_type: 'User',
            target_id: current_omni_user.id,
            request: request
          )

          render json: { ok: true }
        end
      end
    end
  end
end
