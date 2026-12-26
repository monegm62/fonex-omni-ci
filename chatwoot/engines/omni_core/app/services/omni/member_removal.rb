# frozen_string_literal: true

module Omni
  # Phase 11 S1: everything that removing a member from ONE workspace does.
  # #call runs inside the caller's transaction (MembersController#destroy,
  # after the workspace row lock and the self/last-Admin guards), so the
  # removal commits or rolls back as one unit. Work that other processes see
  # (routing of the requeued conversations, queue and stream broadcasts) is
  # collected and only runs in #after_commit!, once the removal is visible.
  #
  # AccountUser is deleted with delete_all, not destroy, so Chatwoot's
  # Agents::DestroyJob never runs; what that job did is done here instead,
  # for THIS account only: inbox and team memberships, the notification
  # setting, and every conversation still assigned to the member.
  class MemberRemoval
    def initialize(account:, membership:, actor:)
      @account = account
      @membership = membership
      @user = membership.user
      @actor = actor
      @released = []
      @unassigned_count = 0
    end

    def call
      go_offline_and_requeue!
      remove_workgroup_and_inbox_memberships!
      remove_team_memberships!
      unassign_remaining_conversations!
      @membership.update!(removed_at: Time.current, removed_by_id: @actor.id)
      ::AccountUser.where(account_id: @account.id, user_id: @user.id).delete_all
      # Left behind, the setting collides with AccountUser's
      # after_create_commit create_notification_setting (unique
      # account_id+user_id) when the member is re-invited.
      ::NotificationSetting.where(account_id: @account.id, user_id: @user.id).delete_all
      self
    end

    # Access goes first: rerouting broadcasts must not reach the removed member's open sockets.
    def after_commit!
      ActionCable.server.broadcast(RoomChannel.account_user_stream(@account.id, @user.id), { event: 'account_user.removed' })
      Omni::AccessInvalidation.publish!(account_id: @account.id, user_id: @user.id, reason: 'removed')
      # Freed all at once, without an event for each.
      Omni::ListReloadNoteJob.request(@account.id) if @unassigned_count.positive?
      routing_engine.route_released!(@released)
      ::Conversations::UnreadCounts::FilteredCountInvalidator.new(@account).conversation_changed! if @unassigned_count.positive?
    end

    private

    def routing_engine
      @routing_engine ||= Omni::RoutingEngine.new(account: @account)
    end

    # Offline without the usual routing effects: the open routed
    # conversations are unassigned here, in this transaction, and routed to
    # other agents only after commit (#after_commit!).
    def go_offline_and_requeue!
      Omni::AgentStateService.new(account: @account).transition!(
        user: @user, state: 'offline', source: 'member_removed', changed_by: @actor, routing_effects: false
      )
      @released = routing_engine.unassign_releasable_conversations!(@user, reason: 'offline')
    end

    def remove_workgroup_and_inbox_memberships!
      Omni::WorkgroupMember.joins(:workgroup)
                           .where(user_id: @user.id, Omni::Workgroup.table_name => { account_id: @account.id })
                           .delete_all
      Omni::ManagedInboxMember.for_account(@account.id).where(user_id: @user.id).delete_all
      ::InboxMember.where(user_id: @user.id, inbox_id: ::Inbox.where(account_id: @account.id).select(:id)).destroy_all
    end

    def remove_team_memberships!
      ::TeamMember.where(user_id: @user.id, team_id: ::Team.where(account_id: @account.id).select(:id)).destroy_all
    end

    # Unassign unresolved conversations that no queue took back (e.g. a manually
    # assigned email chat). Resolved conversations keep assignee_id so historical
    # reports keep attributing past work to the former member (owner decision).
    def unassign_remaining_conversations!
      @unassigned_count = ::Conversation
                          .where(account_id: @account.id, assignee_id: @user.id)
                          .where.not(status: ::Conversation.statuses[:resolved])
                          .update_all(assignee_id: nil)
    end
  end
end
