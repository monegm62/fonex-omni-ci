# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Agents read the help centre, Supervisors and Admins write it; every write is audited.
      class HelpBaseController < BaseController
        before_action -> { require_role!('agent') }

        private

        def audit!(action, record, metadata = {})
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: record.class.name, target_id: record.id, metadata: metadata, request: request
          )
        end

        def writer?
          Omni::Rbac.at_least?(current_workspace_role, 'supervisor')
        end

        def help_center
          @help_center ||= Omni::HelpCenter.for(current_workspace.id)
        end
      end
    end
  end
end
