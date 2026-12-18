# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 slice S1: an Admin manages the members of the current workspace
      # (list, invite, change role, remove). Roles are per workspace (ADR 0009);
      # the Keycloak token role stays a ceiling through BaseController, so a role
      # change applies at the member's next request. Removal marks the membership
      # removed_at instead of deleting it, so sign-in can never re-add the member.
      class MembersController < BaseController
        before_action -> { require_role!('admin') }
        before_action :require_workspace!

        def index
          memberships = filtered_memberships.includes(:user).to_a
          last_activity = last_activity_by_user_id(memberships.map(&:user_id))

          render json: { members: memberships.map { |m| serialize_member(m, last_activity[m.user_id]) } }
        end

        def create
          attrs = invite_attrs
          return render_error('fill_all_fields', 'Fill all fields') if attrs.values.any?(&:blank?)
          return render_error('invalid_email', 'Please enter a valid email address') unless valid_email?(attrs[:email])
          return render_error('invalid_role', 'Select a role') unless Omni::WorkspaceMembership::ROLES.include?(attrs[:role])
          return render_error('cannot_invite_self', 'You cannot invite yourself') if attrs[:email] == current_omni_user.email.downcase

          membership = invite_member!(attrs)
          return render_error('email_already_exists', 'Email already exists') unless membership

          # The 201 returns the name the Admin typed, never the stored name
          # of an existing person added from elsewhere (Phase 11 S1 review).
          render json: { member: serialize_member(membership, name_override: attrs[:name]) }, status: :created
        rescue ActiveRecord::RecordNotUnique
          # Two invites of the same new email at once: the loser of the
          # unique-index race gets the reference error, not a 500.
          render_error('email_already_exists', 'Email already exists')
        end

        def update
          membership = active_membership!
          role = params[:role].to_s
          return render_error('invalid_role', 'Select a role') unless Omni::WorkspaceMembership::ROLES.include?(role)

          case change_role!(membership, role)
          when :cannot_change_own_role
            render_error('cannot_change_own_role', 'You cannot change your own role')
          when :last_admin
            render_error('last_admin', 'A workspace needs at least one Admin')
          else
            render json: { member: serialize_member(membership.reload) }
          end
        end

        def destroy
          membership = active_membership!

          case remove_member!(membership)
          when :cannot_remove_self
            render_error('cannot_remove_self', 'You cannot remove yourself')
          when :last_admin
            render_error('last_admin', 'A workspace needs at least one Admin')
          else
            render json: { removed: true, user_id: membership.user_id }
          end
        end

        private

        def require_workspace!
          return if current_workspace

          render json: { error: 'forbidden', message: 'Access to requested workspace denied' }, status: :forbidden
        end

        def render_error(code, message)
          render json: { error: code, message: message }, status: :unprocessable_entity
        end

        def active_memberships
          Omni::WorkspaceMembership.active.where(account_id: current_workspace.id)
        end

        def active_membership!
          active_memberships.find_by!(user_id: params[:id].to_i)
        end

        def filtered_memberships
          scope = active_memberships.joins(:user).order(::User.arel_table[:name].asc, Omni::WorkspaceMembership.arel_table[:id].asc)
          scope = scope.where(role: params[:role].to_s) if Omni::WorkspaceMembership::ROLES.include?(params[:role].to_s)
          return scope if params[:q].blank?

          pattern = "%#{Omni::WorkspaceMembership.sanitize_sql_like(params[:q].to_s.strip.downcase)}%"
          scope.where(::User.arel_table[:name].lower.matches(pattern).or(::User.arel_table[:email].lower.matches(pattern)))
        end

        def last_activity_by_user_id(user_ids)
          Omni::OidcIdentity.where(user_id: user_ids).pluck(:user_id, :last_login_at).to_h
        end

        def serialize_member(membership, last_activity_at = nil, name_override: nil)
          user = membership.user
          name = name_override.presence || user.name
          {
            user_id: user.id,
            name: name,
            email: user.email,
            role: membership.role,
            initials: user_initials(name),
            last_activity_at: last_activity_at&.iso8601
          }
        end

        def invite_attrs
          {
            name: params[:name].to_s.strip,
            email: params[:email].to_s.strip.downcase,
            role: params[:role].to_s.strip
          }
        end

        # Same rule as the frontend invite dialog: a dot is required after @.
        def valid_email?(email)
          /\A[^\s@]+@[^\s@]+\.[^\s@]+\z/.match?(email)
        end

        # Returns the membership, or nil when the person is already an active member.
        # A removed membership is reactivated with the invited role.
        def invite_member!(attrs)
          membership = nil
          ActiveRecord::Base.transaction do
            user = Omni::UserProvisioner.find_or_create!(email: attrs[:email], name: attrs[:name])
            membership = Omni::WorkspaceMembership.find_or_initialize_by(account_id: current_workspace.id, user_id: user.id)
            if membership.persisted? && !membership.removed?
              membership = nil
              next
            end

            reactivated = membership.persisted?
            membership.assign_attributes(role: attrs[:role], removed_at: nil, removed_by_id: nil)
            membership.save!
            sync_account_user!(user, attrs[:role])
            audit!('member.invited', membership, email: attrs[:email], role: attrs[:role], reactivated: reactivated)
          end
          membership
        end

        # The workspace row lock is taken FIRST, then the guards are checked
        # and the change is made in the same transaction: two Admins demoting
        # or removing each other at once cannot leave zero Admins.
        # Returns :ok, :cannot_change_own_role or :last_admin.
        def change_role!(membership, role)
          ActiveRecord::Base.transaction do
            current_workspace.lock!
            membership.reload
            raise ActiveRecord::RecordNotFound if membership.removed?
            next :cannot_change_own_role if membership.user_id == current_omni_user.id
            next :last_admin if demoting_last_admin?(membership, role)
            next :ok if membership.role == role

            old_role = membership.role
            membership.update!(role: role)
            sync_account_user!(membership.user, role)
            audit!('member.role_changed', membership, email: membership.user.email, old_role: old_role, new_role: role)
            :ok
          end
        end

        # Same lock-then-check order as change_role!. Before the AccountUser
        # row goes, the member is taken offline (their open routed
        # conversations go back to the queue) and their workgroup rows for
        # this workspace are deleted, so removal never strands conversations
        # on someone who is no longer a member. AccountUser is deleted with
        # delete_all, not destroy, so Chatwoot's DestroyJob cannot run
        # half-way if this transaction rolls back.
        # Returns :ok, :cannot_remove_self or :last_admin.
        def remove_member!(membership)
          ActiveRecord::Base.transaction do
            current_workspace.lock!
            membership.reload
            raise ActiveRecord::RecordNotFound if membership.removed?
            next :cannot_remove_self if membership.user_id == current_omni_user.id
            next :last_admin if Omni::WorkspaceMembership.last_admin?(membership)

            Omni::AgentStateService.new(account: current_workspace).transition!(
              user: membership.user, state: 'offline', source: 'member_removed', changed_by: current_omni_user
            )
            Omni::WorkgroupMember.joins(:workgroup)
                                 .where(user_id: membership.user_id,
                                        Omni::Workgroup.table_name => { account_id: current_workspace.id })
                                 .delete_all
            membership.update!(removed_at: Time.current, removed_by_id: current_omni_user.id)
            ::AccountUser.where(account_id: current_workspace.id, user_id: membership.user_id).delete_all
            # delete_all skips Chatwoot's Agents::DestroyJob, which normally
            # destroys the notification setting. Left behind, it collides
            # with AccountUser's after_create_commit create_notification_setting
            # (unique index on account_id+user_id) when the member is
            # re-invited, so delete it here in the same transaction.
            ::NotificationSetting.where(account_id: current_workspace.id, user_id: membership.user_id).delete_all
            audit!('member.removed', membership, email: membership.user.email, role: membership.role)
            :ok
          end
        end

        def sync_account_user!(user, role)
          account_user = ::AccountUser.find_or_initialize_by(account_id: current_workspace.id, user_id: user.id)
          if account_user.new_record?
            # A notification setting stranded by an earlier removal (before
            # remove_member! deleted it) would collide with AccountUser's
            # after_create_commit create_notification_setting on the unique
            # account_id+user_id index; clear it so re-invite recreates both.
            ::NotificationSetting.where(account_id: current_workspace.id, user_id: user.id).delete_all
          end
          account_user.role = role == 'admin' ? 'administrator' : 'agent'
          account_user.save!
        end

        def demoting_last_admin?(membership, role)
          membership.role == 'admin' && role != 'admin' && Omni::WorkspaceMembership.last_admin?(membership)
        end

        def audit!(action, membership, metadata)
          Omni::AuditLog.record!(
            action: action,
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceMembership',
            target_id: membership.id,
            metadata: metadata.merge(user_id: membership.user_id),
            request: request
          )
        end
      end
    end
  end
end
