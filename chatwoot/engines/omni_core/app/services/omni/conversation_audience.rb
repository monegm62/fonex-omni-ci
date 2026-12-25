# frozen_string_literal: true

module Omni
  # The other direction of InboxQueryService#accessible_relation: which people may open one
  # conversation. Used to choose who hears about it (mentions, the typing signal).
  class ConversationAudience
    def initialize(conversation)
      @conversation = conversation
      @account = conversation.account
    end

    def users
      reach = ::User.where(id: ::InboxMember.where(inbox_id: @conversation.inbox_id).select(:user_id))
      admins = ::User.where(id: @account.administrators.select(:id))
      insiders = ::User.where(id: workgroup_member_ids).or(::User.where(id: @conversation.assignee_id))
      reach = reach.and(insiders) if limited?
      # A Collaborator sees their own workgroups only, also as an assignee.
      outside = Omni::WorkspaceMembership.collaborator_users(@account.id).where.not(id: workgroup_member_ids)
      reach.or(admins).where.not(id: outside.select(:id))
    end

    def tokens(except: nil)
      users.where.not(id: except&.id).pluck(:pubsub_token).compact
    end

    # "Filter by assigned workgroup" is on in the workspace.
    def limited?
      return @limited if defined?(@limited)

      @limited = Omni::WorkspaceSetting.find_by(account_id: @account.id)&.filter_by_assigned_workgroup == true
    end

    private

    def workgroup_member_ids
      return ::User.none.select(:id) if @conversation.team_id.blank?

      Omni::WorkgroupMember.joins(:workgroup).where(
        Omni::Workgroup.table_name => { account_id: @account.id, chatwoot_team_id: @conversation.team_id }
      ).select(:user_id)
    end
  end
end
