# frozen_string_literal: true

module Omni
  module Reports
    # The ONE agent-scope rule of the report services (work order R8 B11):
    # workspace members, cut down to the restricted supervisor's workgroup
    # members, then to the requested workgroups and agents (both accept a
    # comma-separated list).
    module ScopeAgents
      def scoped_agent_ids(params)
        ids = Omni::WorkspaceMembership.where(account_id: @account.id).pluck(:user_id)
        ids &= restricted_agent_ids if restricted?
        if params[:workgroup_id].present?
          ids &= Omni::WorkgroupMember.where(workgroup_id: params[:workgroup_id].to_s.split(',').map(&:to_i)).pluck(:user_id)
        end
        ids &= params[:agent_id].to_s.split(',').map(&:to_i) if params[:agent_id].present?
        ids
      end
    end
  end
end
