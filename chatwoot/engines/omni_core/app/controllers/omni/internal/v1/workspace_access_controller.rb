# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Tells omni-ai which user an OIDC subject is and which role they hold in
      # the workspace the browser asked for, so membership and roles stay
      # defined only here (Phase 7 design §3). Read-only, it also returns the
      # workspace's time zone (wayfinder #23: AI analytics days follow it).
      class WorkspaceAccessController < BaseController
        def show
          # A subject is unique only per issuer (OidcIdentity), so both are required.
          identity = Omni::OidcIdentity.find_by!(issuer: params.require(:iss).to_s, subject: params.require(:sub).to_s)
          membership = Omni::WorkspaceMembership.active.find_by!(user_id: identity.user_id, account_id: service_account_id)
          role = Omni::Rbac.effective_role(membership.role, identity.omni_role) || raise(ActiveRecord::RecordNotFound)
          render json: { account_id: membership.account_id, user_id: identity.user_id, role: role,
                         timezone: workspace_timezone(membership.account_id) }
        end

        private

        def workspace_timezone(account_id)
          Omni::WorkspaceSetting.find_by(account_id: account_id)&.timezone.presence || Omni::WorkingHours.default_timezone
        end

        def allowed_issuers
          %w[omni-ai omni-flows]
        end
      end
    end
  end
end
