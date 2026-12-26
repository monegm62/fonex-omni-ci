# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 P11.3: workgroup-level working hours override (B5).
      # Accessible only to an Admin or a Supervisor assigned to THAT workgroup.
      class WorkgroupHoursController < BaseController
        before_action :require_workspace!
        before_action -> { require_role!('supervisor') }
        before_action :load_and_authorize_workgroup!

        rescue_from Omni::WorkingHours::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def show
          render json: serialize_hours
        end

        def update
          # Explicit null clears the override; a body without the key must not.
          return render_missing_hours unless params.key?(:work_availability)

          raw = params[:work_availability]
          normalized = if raw.nil?
                         nil
                       else
                         Omni::WorkingHours.validate_and_normalize!(raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw)
                       end
          @workgroup.update!(work_availability: normalized)
          Omni::AuditLog.record!(
            action: 'workgroup.hours_updated', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::Workgroup', target_id: @workgroup.id,
            metadata: { mode: normalized&.dig('mode'), inherited: normalized.nil? }, request: request
          )
          render json: serialize_hours
        end

        private

        def render_missing_hours
          render json: { error: 'unprocessable_entity', message: 'work_availability is required (null clears it)' },
                 status: :unprocessable_entity
        end

        def require_workspace!
          return if current_workspace

          render json: { error: 'forbidden', message: 'Access to requested workspace denied' }, status: :forbidden
        end

        def load_and_authorize_workgroup!
          @workgroup = Omni::Workgroup.for_account(current_workspace.id).find(params[:id])
          return if Omni::Rbac.at_least?(current_workspace_role, 'admin')
          return if Omni::WorkgroupMember.exists?(workgroup_id: @workgroup.id, user_id: current_omni_user.id)

          render json: { error: 'forbidden', message: 'Only a supervisor of this workgroup or an admin can manage its hours' },
                 status: :forbidden
        end

        def serialize_hours
          setting = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)
          {
            workgroup_id: @workgroup.id,
            timezone: setting&.timezone.presence || Omni::WorkingHours.default_timezone,
            work_availability: @workgroup.work_availability,
            effective_hours: @workgroup.work_availability || setting&.work_availability,
            source: Omni::WorkingHours.effective_source(account: current_workspace, workgroup: @workgroup)
          }
        end
      end
    end
  end
end
