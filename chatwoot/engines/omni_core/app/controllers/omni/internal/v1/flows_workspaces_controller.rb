# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # PUT /flows/workspace: omni-flows says whether the workspace has an active flow and its
      # Handover Timeout. Sent whole, so repeating it is harmless.
      class FlowsWorkspacesController < FlowsBaseController
        def update
          active = body['active']
          timeout = body.fetch('handover_timeout_sec', 0)
          unless [true, false].include?(active) && timeout.is_a?(Integer)
            raise Omni::FlowError.new('invalid_workspace', 'active (boolean) and handover_timeout_sec (integer) are expected')
          end

          Omni::FlowWorkspace.for_account!(account.id).update!(active: active, handover_timeout_sec: timeout)
          render json: { active: active, handover_timeout_sec: timeout }
        end
      end
    end
  end
end
