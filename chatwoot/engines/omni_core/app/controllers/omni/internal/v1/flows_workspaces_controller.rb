# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # PUT /flows/workspace: omni-flows says whether the workspace has an active flow, its
      # Handover Timeout and the types of the live out_of_working_hours flows (absent from an older
      # omni-flows: none). Sent whole, so repeating it is harmless.
      class FlowsWorkspacesController < FlowsBaseController
        def update
          active = body['active']
          timeout = body.fetch('handover_timeout_sec', 0)
          types = body.fetch('out_of_hours_flow_types', [])
          unless [true, false].include?(active) && timeout.is_a?(Integer) && types.is_a?(Array) && types.all?(String)
            raise Omni::FlowError.new('invalid_workspace', 'active (boolean), handover_timeout_sec (integer) and ' \
                                                           'out_of_hours_flow_types (strings) are expected')
          end

          Omni::FlowWorkspace.for_account!(account.id)
                             .update!(active: active, handover_timeout_sec: timeout, out_of_hours_flow_types: types)
          render json: { active: active, handover_timeout_sec: timeout }
        end
      end
    end
  end
end
