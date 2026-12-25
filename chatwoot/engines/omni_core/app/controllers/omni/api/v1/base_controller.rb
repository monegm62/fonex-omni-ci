# frozen_string_literal: true

module Omni
  module Api
    module V1
      class BaseController < ActionController::API
        # Actions open to a signed-in person who has no workspace (yet).
        class_attribute :actions_without_workspace, default: [].freeze

        before_action :authenticate_oidc_user!

        rescue_from Omni::JwtVerifier::VerificationError do |e|
          render json: { error: 'unauthorized', message: e.message }, status: :unauthorized
        end

        rescue_from Omni::IdentityMapper::MappingError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InvitationError do |e|
          render json: { error: e.code, message: e.message }, status: e.http_status
        end

        rescue_from ActiveRecord::RecordNotFound do
          render json: { error: 'not_found', message: 'Resource not found' }, status: :not_found
        end

        rescue_from ActiveRecord::RecordInvalid do |e|
          render json: { error: 'unprocessable_entity', message: e.record.errors.full_messages.join(', ') },
                 status: :unprocessable_entity
        end

        private

        attr_reader :current_omni_user, :current_oidc_identity, :current_claims, :current_workspace, :current_workspace_role

        def authenticate_oidc_user!
          token = extract_bearer_token
          raise Omni::JwtVerifier::VerificationError, 'Missing Authorization bearer token' if token.blank?

          @current_claims = jwt_verifier.verify(token)
          @current_omni_user, @current_oidc_identity = identity_mapper.resolve!(@current_claims)
          resolve_active_workspace!
          return if performed? || current_workspace || actions_without_workspace.include?(action_name)

          render json: { error: 'no_workspace', message: 'User is not assigned to any workspace' }, status: :forbidden
        end

        def try_authenticate_oidc_user
          token = extract_bearer_token
          return false if token.blank?

          claims = jwt_verifier.verify(token)
          @current_omni_user, @current_oidc_identity = identity_mapper.resolve!(claims)
          resolve_active_workspace!
          true
        rescue StandardError
          false
        end

        def extract_bearer_token
          header = request.headers['Authorization'].to_s
          return nil unless header.start_with?('Bearer ')

          header.delete_prefix('Bearer ').strip
        end

        def resolve_active_workspace!
          requested_id = request.headers['X-Omni-Workspace-Id'].presence
          memberships = Omni::WorkspaceMembership.active.where(user_id: @current_omni_user.id).includes(:account)

          membership = memberships.find_by(account_id: requested_id.to_i) if requested_id
          # A remembered workspace that was suspended must not keep the person away from /me and the list.
          requested_id = membership = nil if membership && !membership.account.active? && actions_without_workspace.include?(action_name)
          membership ||= memberships.order(:account_id).find { |m| m.account.active? } unless requested_id

          return render_workspace_refused(membership) if requested_id && !membership&.account&.active?

          @current_workspace = membership&.account
          @current_workspace_role = Omni::Rbac.effective_role(membership&.role, @current_oidc_identity.omni_role)
        end

        def render_workspace_refused(membership)
          if membership
            render json: { error: 'workspace_suspended', message: 'Account Suspended' }, status: :forbidden
          else
            render json: { error: 'forbidden', message: 'Access to requested workspace denied' }, status: :forbidden
          end
        end

        # The caller's role in the workspace of `membership`.
        def effective_role_in(membership)
          Omni::Rbac.effective_role(membership&.role, current_oidc_identity.omni_role)
        end

        def require_role!(minimum_role)
          return if Omni::Rbac.at_least?(current_workspace_role, minimum_role)

          render json: {
            error: 'forbidden',
            message: "Requires at least '#{minimum_role}' role"
          }, status: :forbidden
        end

        def require_permission!(permission)
          return if Omni::Rbac.can?(current_workspace_role, permission)

          render json: {
            error: 'forbidden',
            message: "Permission '#{permission}' denied for role '#{current_workspace_role}'"
          }, status: :forbidden
        end

        def jwt_verifier
          @jwt_verifier ||= Omni::JwtVerifier.new
        end

        def identity_mapper
          @identity_mapper ||= Omni::IdentityMapper.new
        end

        def user_initials(name)
          parts = name.to_s.strip.split(/\s+/)
          return 'U' if parts.empty?

          parts.first(2).map { |p| p[0].upcase }.join
        end
      end
    end
  end
end
