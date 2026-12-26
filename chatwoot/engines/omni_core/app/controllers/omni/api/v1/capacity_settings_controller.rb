# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 B2: workspace-level capacity enforcement switch (Off by default)
      # and default agent capacity. Admin only, audited.
      class CapacitySettingsController < BaseController
        before_action -> { require_role!('admin') }
        before_action :require_workspace!

        rescue_from Omni::AgentCapacity::InvalidCapacity do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def show
          render json: { capacity_settings: Omni::AgentCapacity.settings_for(current_workspace.id) }
        end

        def update
          setting = Omni::WorkspaceSetting.find_or_initialize_by(account_id: current_workspace.id)
          if params.key?(:check_on_agents_capacity)
            setting.check_on_agents_capacity = ActiveModel::Type::Boolean.new.cast(params[:check_on_agents_capacity]) == true
          end
          if params.key?(:agents_capacity)
            setting.agents_capacity = Omni::AgentCapacity.parse_non_negative_int!(
              params[:agents_capacity], 'agents_capacity'
            )
          end
          setting.save!

          Omni::AuditLog.record!(
            action: 'workspace.capacity_settings_updated',
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: 'Omni::WorkspaceSetting',
            target_id: setting.id,
            metadata: {
              check_on_agents_capacity: setting.check_on_agents_capacity,
              agents_capacity: setting.agents_capacity
            },
            request: request
          )
          Omni::MonitorSnapshotPublisher.notify!(account_id: current_workspace.id, reason: 'capacity_updated')

          render json: { capacity_settings: Omni::AgentCapacity.settings_for(current_workspace.id) }
        end

        private

        def require_workspace!
          return if current_workspace

          render json: { error: 'forbidden', message: 'Access to requested workspace denied' }, status: :forbidden
        end
      end
    end
  end
end
