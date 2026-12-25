# frozen_string_literal: true

module Omni
  module Api
    module V1
      class WorkspacesController < BaseController
        self.actions_without_workspace = %w[index].freeze

        before_action -> { require_role!('admin') },
                      only: %i[branding update_timezone update_not_ready_thresholds update_csat_goal]

        def index
          query = params[:q].to_s.strip.downcase
          memberships = Omni::WorkspaceMembership.active.where(user_id: current_omni_user.id).includes(:account).order(:account_id)
          account_ids = memberships.map(&:account_id)
          settings_by_id = Omni::WorkspaceSetting.where(account_id: account_ids).index_by(&:account_id)
          counts_by_id = Omni::WorkspaceMembership.active.where(account_id: account_ids).group(:account_id).count

          emails_by_id = first_admin_emails(account_ids)
          items = memberships.map do |m|
            serialize_workspace_item(m, settings_by_id[m.account_id], counts_by_id.fetch(m.account_id, 1))
              .merge(email_address: emails_by_id[m.account_id])
          end
          items = filter_workspaces(items, query) if query.present?

          render json: { workspaces: items }
        end

        def branding
          target_id = params[:id].to_i
          return render_admin_required unless admin_of?(target_id)

          setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: target_id)
          permitted = branding_params.to_h.slice(*Omni::WorkspaceSetting::ALLOWED_BRANDING_KEYS)
          setting.branding = (setting.branding || {}).merge(permitted)
          setting.save!

          Omni::AuditLog.record!(
            action: 'workspace.branding_updated',
            actor_user_id: current_omni_user.id,
            account_id: target_id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: { updated_keys: permitted.keys },
            request: request
          )

          render json: { workspace_id: target_id, branding: setting.resolved_branding }
        end

        def update_timezone
          target_id = params[:id].to_i
          return render_admin_required unless admin_of?(target_id)

          setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: target_id)
          setting.timezone = params[:timezone].to_s.strip
          unless setting.save
            render json: { error: 'unprocessable_entity', message: setting.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          Omni::AuditLog.record!(
            action: 'workspace.timezone_updated',
            actor_user_id: current_omni_user.id,
            account_id: target_id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: { timezone: setting.timezone },
            request: request
          )

          render json: { workspace_id: target_id, timezone: setting.timezone }
        end

        # Not Ready adherence thresholds (R7 B6), admin-only like the
        # workspace timezone above.
        def update_not_ready_thresholds
          target_id = params[:id].to_i
          return render_admin_required unless admin_of?(target_id)

          setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: target_id)
          setting.not_ready_warning_min = params[:not_ready_warning_min] if params.key?(:not_ready_warning_min)
          setting.not_ready_exceeded_min = params[:not_ready_exceeded_min] if params.key?(:not_ready_exceeded_min)
          unless setting.save
            render json: { error: 'unprocessable_entity', message: setting.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          Omni::AuditLog.record!(
            action: 'workspace.not_ready_thresholds_updated',
            actor_user_id: current_omni_user.id,
            account_id: target_id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: setting.resolved_not_ready_thresholds,
            request: request
          )

          thresholds = setting.resolved_not_ready_thresholds
          render json: {
            workspace_id: target_id,
            not_ready_warning_min: thresholds[:warning_min],
            not_ready_exceeded_min: thresholds[:exceeded_min]
          }
        end

        # CSAT goal line of the CSAT dashboard (work order R8 B13),
        # admin-only like the Not Ready thresholds above.
        def update_csat_goal
          target_id = params[:id].to_i
          return render_admin_required unless admin_of?(target_id)

          setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: target_id)
          setting.csat_goal_pct = params[:csat_goal_pct]
          unless setting.save
            render json: { error: 'unprocessable_entity', message: setting.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          Omni::AuditLog.record!(
            action: 'workspace.csat_goal_updated', actor_user_id: current_omni_user.id, account_id: target_id,
            target_type: 'Omni::WorkspaceSetting', target_id: setting.id,
            metadata: { csat_goal_pct: setting.resolved_csat_goal_pct }, request: request
          )
          render json: { workspace_id: target_id, csat_goal_pct: setting.resolved_csat_goal_pct }
        end

        private

        def admin_of?(account_id)
          membership = Omni::WorkspaceMembership.active.find_by(account_id: account_id, user_id: current_omni_user.id)
          membership&.account&.active? && Omni::Rbac.at_least?(effective_role_in(membership), 'admin')
        end

        def render_admin_required
          render json: { error: 'forbidden', message: 'Admin access required for target workspace' }, status: :forbidden
        end

        def serialize_workspace_item(membership, setting, users_count)
          branding = setting ? setting.resolved_branding : Omni::WorkspaceSetting::DEFAULT_BRANDING
          thresholds = (setting || Omni::WorkspaceSetting.new).resolved_not_ready_thresholds
          {
            id: membership.account.id,
            name: membership.account.name,
            role: effective_role_in(membership),
            users_count: users_count,
            status: membership.account.status,
            facebook: setting&.resolved_business_profile&.dig('facebook'),
            instagram: setting&.resolved_business_profile&.dig('instagram'),
            logo_url: branding['workspace_logo_url'],
            website: branding['workspace_website'],
            branding: branding,
            not_ready_warning_min: thresholds[:warning_min],
            not_ready_exceeded_min: thresholds[:exceeded_min],
            csat_goal_pct: (setting || Omni::WorkspaceSetting.new).resolved_csat_goal_pct
          }
        end

        # The e-mail on a card: the workspace's longest-serving active Admin.
        def first_admin_emails(account_ids)
          one_each = Arel.sql('DISTINCT ON (omni.workspace_memberships.account_id) omni.workspace_memberships.account_id')
          Omni::WorkspaceMembership.active.where(account_id: account_ids, role: 'admin').joins(:user)
                                   .order(:account_id, :created_at, :id).pluck(one_each, 'users.email').to_h
        end

        def filter_workspaces(items, query)
          items.select do |ws|
            ws[:name].downcase.include?(query) || ws[:id].to_s.include?(query) ||
              ws.values_at(:website, :email_address).any? { |value| value.to_s.downcase.include?(query) }
          end
        end

        def branding_params
          params.permit(
            :product_name, :primary_color, :primary_dark_color,
            :accent_color, :logo_url, :workspace_logo_url, :workspace_website
          )
        end
      end
    end
  end
end
