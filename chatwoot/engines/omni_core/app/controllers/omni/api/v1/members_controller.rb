# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 slice S1: an Admin manages the members of the current workspace
      # (list, change role, remove; InvitationsController brings people in). Roles are per workspace (ADR 0009), and
      # a change applies at the member's next request. Removal marks the membership
      # removed_at instead of deleting it, so sign-in can never re-add the member.
      class MembersController < BaseController
        before_action -> { require_role!('admin') }
        before_action :require_workspace!

        def index
          memberships = filtered_memberships.includes(:user).to_a
          last_activity = last_activity_by_user_id(memberships.map(&:user_id))

          render json: { members: memberships.map { |m| serialize_member(m, last_activity[m.user_id]) } }
        end

        def update
          membership = active_membership!
          if params.key?(:capacity)
            apply_capacity_update!(membership)
            return render json: { member: serialize_member(membership.reload) } unless params.key?(:role)
          end

          role = params[:role].to_s
          return render_error('invalid_role', 'Select a role') unless Omni::WorkspaceMembership::ROLES.include?(role)

          handle_role_change_result(membership, member_actions.change_role!(membership, role))
        rescue Omni::AgentCapacity::InvalidCapacity => e
          render_error('invalid_capacity', e.message)
        end

        def destroy
          membership = active_membership!

          case member_actions.remove_member!(membership)
          when :forbidden
            render_forbidden
          when :cannot_remove_self
            render_error('cannot_remove_self', 'You cannot remove yourself')
          when :last_admin
            render_error('last_admin', 'A workspace needs at least one Admin')
          else
            render json: { removed: true, user_id: membership.user_id,
                           api_keys: Omni::ApiKey.left_by(membership).as_json(only: %i[id name key_prefix]) }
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

        def render_forbidden
          render json: { error: 'forbidden', message: "Requires at least 'admin' role" }, status: :forbidden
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

        def serialize_member(membership, last_activity_at = nil)
          user = membership.user
          {
            user_id: user.id,
            name: user.name,
            email: user.email,
            role: membership.role,
            initials: user_initials(user.name),
            last_activity_at: last_activity_at&.iso8601,
            capacity: Omni::AgentCapacity.serialized_capacity(membership)
          }
        end

        def member_actions
          @member_actions ||= Omni::MemberActions.new(account: current_workspace, actor: current_omni_user, request: request)
        end

        def apply_capacity_update!(membership)
          raw = params[:capacity].respond_to?(:to_unsafe_h) ? params[:capacity].to_unsafe_h : params[:capacity]
          clean_cap = Omni::AgentCapacity.normalize_capacity!(raw, existing: membership.capacity)
          membership.update!(capacity: clean_cap)
          Omni::AuditLog.record!(
            action: 'member.capacity_updated', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceMembership', target_id: membership.id,
            metadata: { user_id: membership.user_id, capacity: clean_cap }, request: request
          )
          Omni::MonitorSnapshotPublisher.notify!(account_id: current_workspace.id, reason: 'capacity_updated')
        end

        def handle_role_change_result(membership, result)
          case result
          when :forbidden then render_forbidden
          when :cannot_change_own_role then render_error('cannot_change_own_role', 'You cannot change your own role')
          when :last_admin then render_error('last_admin', 'A workspace needs at least one Admin')
          else render json: { member: serialize_member(membership.reload) }
          end
        end
      end
    end
  end
end
