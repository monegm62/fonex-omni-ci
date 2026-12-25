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

        # users(uid, provider) is the unique index behind a user's email
        # (uid = email for provider 'email'); index_users_on_email is not unique.
        EMAIL_TAKEN_INDEXES = %w[index_users_on_uid_and_provider idx_omni_ws_memberships_account_user].freeze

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

          result = member_actions.invite!(**attrs)
          return render_forbidden if result == :forbidden
          return render_error('email_already_exists', 'Email already exists') if result == :email_taken

          membership = result.first
          # The 201 returns the name the Admin typed, never the stored name
          # of an existing person added from elsewhere (Phase 11 S1 review).
          render json: { member: serialize_member(membership, name_override: attrs[:name]) }, status: :created
        rescue ActiveRecord::RecordNotUnique => e
          # Two invites of the same email at once: the loser of the user or
          # membership unique-index race gets the reference error. Any other
          # unique violation is a real bug and stays a 500.
          raise unless EMAIL_TAKEN_INDEXES.any? { |index| e.message.include?(%("#{index}")) }

          render_error('email_already_exists', 'Email already exists')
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

        def serialize_member(membership, last_activity_at = nil, name_override: nil)
          user = membership.user
          name = name_override.presence || user.name
          {
            user_id: user.id,
            name: name,
            email: user.email,
            role: membership.role,
            initials: user_initials(name),
            last_activity_at: last_activity_at&.iso8601,
            capacity: Omni::AgentCapacity.serialized_capacity(membership)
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
