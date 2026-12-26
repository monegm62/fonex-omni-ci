# frozen_string_literal: true

module Omni
  class WorkgroupVisibilityScope
    def initialize(account:, user:, role:)
      @account = account
      @user = user
      @role = role.to_s
    end

    def restricted?
      return false if @role == 'admin'

      setting = Omni::WorkspaceSetting.find_by(account_id: @account.id)
      setting&.filter_by_assigned_workgroup == true
    end

    def visible_workgroup_ids
      return nil unless restricted?

      @visible_workgroup_ids ||= Omni::WorkgroupMember
                                 .joins(:workgroup)
                                 .where(user_id: @user.id)
                                 .where(Omni::Workgroup.table_name => { account_id: @account.id })
                                 .pluck(:workgroup_id)
    end

    def scope_workgroups(relation)
      ids = visible_workgroup_ids
      ids.nil? ? relation : relation.where(id: ids)
    end

    def scope_queue_entries(relation)
      ids = visible_workgroup_ids
      ids.nil? ? relation : relation.where(workgroup_id: ids)
    end
    alias scope_routing_rules scope_queue_entries

    def scope_agent_states(relation)
      ids = visible_workgroup_ids
      return relation if ids.nil?

      peer_ids = Omni::WorkgroupMember.where(workgroup_id: ids).distinct.pluck(:user_id)
      relation.where(user_id: (peer_ids + [@user.id]).uniq)
    end
  end
end
