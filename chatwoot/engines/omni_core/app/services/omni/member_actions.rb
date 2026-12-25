# frozen_string_literal: true

module Omni
  # Lock-then-check invites, role changes and member removals (Phase 11 P11.1).
  # Takes the workspace row lock FIRST, then re-checks that the actor is still an
  # active Admin and that the workspace keeps at least one active Admin. Redis
  # invalidation and ActionCable/routing side effects run only after commit.
  class MemberActions
    def initialize(account:, actor:, request: nil)
      @account = account
      @actor = actor
      @request = request
    end

    # Returns :ok, :forbidden, :cannot_change_own_role, or :last_admin.
    def change_role!(membership, role)
      changed = false
      reconnect = false
      released = []
      result = ActiveRecord::Base.transaction do
        lock_workspace!
        next :forbidden unless actor_still_admin?

        membership.reload
        raise ActiveRecord::RecordNotFound if membership.removed?
        next :cannot_change_own_role if membership.user_id == @actor.id
        next :last_admin if demoting_last_admin?(membership, role)
        next :ok if membership.role == role

        old_role = membership.role
        membership.update!(role: role)
        sync_account_user!(membership.user, role)
        released = sync_collaborator_state!(membership.user, old_role, role)
        audit!('member.role_changed', membership, email: membership.user.email, old_role: old_role, new_role: role)
        reconnect = [old_role, role].include?('collaborator')
        changed = true
        :ok
      end
      after_role_change!(membership.user_id, released, reconnect) if changed
      result
    end

    # Returns :ok, :forbidden, :cannot_remove_self, or :last_admin.
    def remove_member!(membership)
      removal = nil
      result = ActiveRecord::Base.transaction do
        lock_workspace!
        next :forbidden unless actor_still_admin?

        membership.reload
        raise ActiveRecord::RecordNotFound if membership.removed?
        next :cannot_remove_self if membership.user_id == @actor.id
        next :last_admin if Omni::WorkspaceMembership.last_admin?(membership)

        removal = Omni::MemberRemoval.new(account: @account, membership: membership, actor: @actor).call
        audit!('member.removed', membership, email: membership.user.email, role: membership.role)
        :ok
      end
      removal&.after_commit!
      result
    end

    # Returns [membership, reactivated], :forbidden, or :email_taken.
    # UserProvisioner only writes to the database, so the lock is never held over a network call.
    def invite!(email:, name:, role:)
      membership = nil
      reactivated = false
      result = ActiveRecord::Base.transaction do
        lock_workspace!
        next :forbidden unless actor_still_admin?

        user = Omni::UserProvisioner.find_or_create!(email: email, name: name)
        membership = Omni::WorkspaceMembership.find_or_initialize_by(account_id: @account.id, user_id: user.id)
        next :email_taken if membership.persisted? && !membership.removed?

        reactivated = membership.persisted?
        membership.update!(role: role, removed_at: nil, removed_by_id: nil)
        sync_account_user!(user, role)
        audit!('member.invited', membership, email: email, role: role, reactivated: reactivated)
        :ok
      end
      return result unless result == :ok

      Omni::AccessInvalidation.publish!(account_id: @account.id, user_id: membership.user_id, reason: 'reactivated') if reactivated
      [membership, reactivated]
    end

    def sync_account_user!(user, role)
      account_user = ::AccountUser.find_or_initialize_by(account_id: @account.id, user_id: user.id)
      if account_user.new_record?
        # Clear any stranded notification setting so AccountUser's
        # after_create_commit callback never collides on account_id+user_id.
        ::NotificationSetting.where(account_id: @account.id, user_id: user.id).delete_all
      end
      account_user.role = role == 'admin' ? 'administrator' : 'agent'
      account_user.save!
    end

    private

    # NO KEY UPDATE: sign-ins inserting rows that reference the account (FK KEY SHARE) do not deadlock with it.
    def lock_workspace!
      @account.lock!('FOR NO KEY UPDATE')
    end

    def after_role_change!(user_id, released, reconnect)
      # Closes the member's RoomChannel socket; it reconnects with the streams the new role may have.
      if reconnect
        ActionCable.server.broadcast(RoomChannel.account_user_stream(@account.id, user_id), { event: 'account_user.role_changed' })
      end
      Omni::AccessInvalidation.publish!(account_id: @account.id, user_id: user_id, reason: 'role_changed')
      Omni::RoutingEngine.new(account: @account).route_released!(released) if released.any?
    end

    def actor_still_admin?
      ActiveRecord::Base.uncached do
        Omni::WorkspaceMembership.active.exists?(account_id: @account.id, user_id: @actor.id, role: 'admin')
      end
    end

    def sync_collaborator_state!(user, old_role, new_role)
      return [] unless old_role == 'collaborator' || new_role == 'collaborator'

      wg_members = Omni::WorkgroupMember.joins(:workgroup)
                                        .where(user_id: user.id, Omni::Workgroup.table_name => { account_id: @account.id })
      if new_role == 'collaborator'
        wg_members.update_all(routable: false)
        Omni::AgentStateService.new(account: @account).transition!(
          user: user, state: 'offline', source: 'supervisor', changed_by: @actor, routing_effects: false
        )
        released = Omni::RoutingEngine.new(account: @account).unassign_releasable_conversations!(user, reason: 'offline')
        ::Conversation.where(account_id: @account.id, assignee_id: user.id)
                      .where.not(status: ::Conversation.statuses[:resolved])
                      .update_all(assignee_id: nil)
        return released
      end

      wg_members.update_all(routable: true)
      []
    end

    def demoting_last_admin?(membership, role)
      membership.role == 'admin' && role != 'admin' && Omni::WorkspaceMembership.last_admin?(membership)
    end

    def audit!(action, membership, metadata)
      Omni::AuditLog.record!(
        action: action,
        actor_user_id: @actor.id,
        account_id: @account.id,
        target_type: 'Omni::WorkspaceMembership',
        target_id: membership.id,
        metadata: metadata.merge(user_id: membership.user_id),
        request: @request
      )
    end
  end
end
