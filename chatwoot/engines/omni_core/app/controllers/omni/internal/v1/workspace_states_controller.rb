# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # omni-flows and omni-ai ask before they start work of their own. Answers for every state.
      class WorkspaceStatesController < BaseController
        skip_before_action :require_active_workspace!

        def show
          render json: { account_id: service_account_id, active: Omni::CompanyStatus.active?(service_account_id) }
        end

        private

        def allowed_issuers
          %w[omni-ai omni-flows]
        end
      end
    end
  end
end
