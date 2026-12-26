# frozen_string_literal: true

module Omni
  module Api
    module V1
      class MeController < BaseController
        self.actions_without_workspace = %w[show update_preferences].freeze

        def show
          workspaces = load_user_workspaces
          setting = current_workspace ? Omni::WorkspaceSetting.find_by(account_id: current_workspace.id) : nil
          installation = Omni::Installation.first

          render json: {
            user: serialize_user,
            role: current_workspace_role,
            permissions: Omni::Rbac.permissions_for(current_workspace_role)
                                   .merge(system_health_backend: Omni::Installation.owner?(current_omni_user)),
            installation_owner: Omni::Installation.owner?(current_omni_user),
            maintenance: installation&.maintenance,
            support_url: installation&.support_url,
            subscription: subscription_notice(setting),
            licence: licence_notice(installation),
            active_workspace: serialize_workspace(current_workspace, setting),
            workspaces: workspaces,
            pending_invitations_count: Omni::Invitation.usable.visible_to(current_omni_user, current_claims).count,
            branding: setting ? setting.resolved_branding : Omni::WorkspaceSetting::DEFAULT_BRANDING
          }
        end

        def update_preferences
          locale = params[:preferred_locale].to_s
          unless Omni::OidcIdentity::LOCALES.include?(locale)
            render json: { error: 'unprocessable_entity', message: 'preferred_locale must be en or ar' },
                   status: :unprocessable_entity
            return
          end

          current_oidc_identity.update!(preferred_locale: locale)
          Omni::AuditLog.record!(
            action: 'profile.preferences_updated',
            actor_user_id: current_omni_user.id,
            account_id: current_workspace&.id,
            target_type: 'Omni::OidcIdentity',
            target_id: current_oidc_identity.id,
            metadata: { preferred_locale: locale },
            request: request
          )

          render json: { user: serialize_user }
        end

        private

        # For Admins only, from 14 days before the end of the subscription.
        def subscription_notice(setting)
          return unless current_workspace_role == 'admin'

          Omni::License.for_account(current_workspace.id)
                       .ending_notice(setting&.timezone.presence || Omni::WorkingHours.default_timezone)
        end

        # The owner is told before the licence ends. An Admin only that nothing new can be added.
        def licence_notice(installation)
          owner = Omni::Installation.owner?(current_omni_user)
          return unless owner || current_workspace_role == 'admin'

          notice = Omni::InstallationLicence.shared(installation).notice
          return notice if owner

          { state: 'ended' } if notice && notice[:state] == 'ended'
        rescue StandardError => e
          # Nobody stays outside because of the licence.
          Rails.logger.error("[Omni::MeController] licence notice: #{e.class}")
          nil
        end

        def serialize_user
          {
            id: current_oidc_identity.id,
            chatwoot_user_id: current_omni_user.id,
            name: current_omni_user.display_name.presence || current_omni_user.name,
            email: current_omni_user.email,
            initials: user_initials(current_omni_user.display_name.presence || current_omni_user.name),
            role: current_workspace_role,
            preferred_locale: current_oidc_identity.preferred_locale,
            pubsub_token: current_omni_user.pubsub_token
          }
        end

        def serialize_workspace(account, setting)
          return nil unless account

          branding = setting ? setting.resolved_branding : Omni::WorkspaceSetting::DEFAULT_BRANDING
          thresholds = (setting || Omni::WorkspaceSetting.new).resolved_not_ready_thresholds
          {
            id: account.id,
            name: account.name,
            logo_url: branding['workspace_logo_url'],
            website: branding['workspace_website'],
            default_locale: setting&.default_locale || 'en',
            timezone: setting&.timezone.presence || Omni::WorkingHours.default_timezone,
            not_ready_warning_min: thresholds[:warning_min],
            not_ready_exceeded_min: thresholds[:exceeded_min],
            csat_goal_pct: (setting || Omni::WorkspaceSetting.new).resolved_csat_goal_pct
          }
        end

        def load_user_workspaces
          memberships = Omni::WorkspaceMembership.active.where(user_id: current_omni_user.id).includes(:account).order(:account_id)
          settings_by_id = Omni::WorkspaceSetting.where(account_id: memberships.map(&:account_id)).index_by(&:account_id)

          memberships.map do |m|
            serialize_workspace(m.account, settings_by_id[m.account_id]).merge(role: effective_role_in(m), status: m.account.status)
          end
        end
      end
    end
  end
end
