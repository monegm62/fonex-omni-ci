# frozen_string_literal: true

module Omni
  module Api
    module V1
      class TicketSavedFiltersController < BaseController
        PRESETS = [
          { key: 'my_assigned', filters: { assigned_to_me: true } },
          { key: 'unassigned', filters: { unassigned: true } },
          { key: 'open', filters: { status: 'open' } },
          { key: 'urgent', filters: { priority: 'urgent' } },
          { key: 'overdue', filters: { overdue: true } }
        ].freeze

        def index
          filters = Omni::TicketSavedFilter.visible_to(current_workspace.id, current_omni_user.id)
                                           .order(is_shared: :desc, name: :asc)
          render json: {
            presets: PRESETS,
            saved_filters: filters.map { |f| serialize(f) }
          }
        end

        def create
          want_shared = ActiveModel::Type::Boolean.new.cast(params[:is_shared]) || false
          if want_shared && !Omni::Rbac.at_least?(current_workspace_role, 'supervisor')
            return render json: { error: 'forbidden', message: 'Supervisor role required to share a saved filter' }, status: :forbidden
          end

          saved = Omni::TicketSavedFilter.create!(
            account: current_workspace,
            created_by_user: current_omni_user,
            name: params[:name],
            is_shared: want_shared,
            filters: raw_filters_hash
          )
          record_audit!('ticket_saved_filter.created', saved)
          render json: { saved_filter: serialize(saved) }, status: :created
        end

        def update
          saved = find_visible_filter!
          return render_forbidden unless can_manage?(saved)

          want_shared = params.key?(:is_shared) ? ActiveModel::Type::Boolean.new.cast(params[:is_shared]) : saved.is_shared?
          if want_shared && !Omni::Rbac.at_least?(current_workspace_role, 'supervisor')
            return render json: { error: 'forbidden', message: 'Supervisor role required to share a saved filter' }, status: :forbidden
          end

          updates = {}
          updates[:name] = params[:name] if params.key?(:name)
          updates[:is_shared] = want_shared if params.key?(:is_shared)
          updates[:filters] = raw_filters_hash if params.key?(:filters)
          saved.update!(updates)
          record_audit!('ticket_saved_filter.updated', saved)
          render json: { saved_filter: serialize(saved) }
        end

        def destroy
          saved = find_visible_filter!
          return render_forbidden unless can_manage?(saved)

          sid = saved.id
          meta = { name: saved.name, is_shared: saved.is_shared? }
          saved.destroy!
          Omni::AuditLog.record!(
            action: 'ticket_saved_filter.deleted', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::TicketSavedFilter', target_id: sid, metadata: meta, request: request
          )
          head :no_content
        end

        private

        def find_visible_filter!
          Omni::TicketSavedFilter.visible_to(current_workspace.id, current_omni_user.id).find(params[:id])
        end

        def can_manage?(saved)
          return Omni::Rbac.at_least?(current_workspace_role, 'supervisor') if saved.is_shared?

          saved.created_by_user_id == current_omni_user.id
        end

        def render_forbidden
          render json: { error: 'forbidden', message: 'You cannot modify this saved filter' }, status: :forbidden
        end

        def raw_filters_hash
          raw = params[:filters]
          return {} unless raw.respond_to?(:to_unsafe_h) || raw.is_a?(Hash)

          raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
        end

        def serialize(saved)
          {
            id: saved.id, name: saved.name, is_shared: saved.is_shared?,
            filters: saved.filters, created_by_user_id: saved.created_by_user_id,
            can_edit: can_manage?(saved),
            created_at: saved.created_at.iso8601, updated_at: saved.updated_at.iso8601
          }
        end

        def record_audit!(action, saved)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::TicketSavedFilter', target_id: saved.id,
            metadata: { name: saved.name, is_shared: saved.is_shared? }, request: request
          )
        end
      end
    end
  end
end
