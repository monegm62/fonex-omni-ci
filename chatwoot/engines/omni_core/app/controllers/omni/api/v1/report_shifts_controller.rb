# frozen_string_literal: true

module Omni
  module Api
    module V1
      class ReportShiftsController < BaseController
        before_action :require_workspace!
        before_action -> { require_role!('supervisor') }

        def index
          shifts = Omni::Shift.for_account(current_workspace.id).order(:name)
          render json: { shifts: shifts.map { |shift| serialize_shift(shift) } }
        end

        def create
          attrs = shift_params.merge(account_id: current_workspace.id)
          if attrs[:timezone].blank?
            ws_tz = Omni::WorkspaceSetting.find_by(account_id: current_workspace.id)&.timezone.presence
            attrs[:timezone] = ws_tz || Omni::WorkingHours.default_timezone
          end
          shift = Omni::Shift.new(attrs)
          unless shift.save
            render json: { error: 'unprocessable_entity', message: shift.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          audit!('report.shift_created', shift, { name: shift.name })
          render json: { shift: serialize_shift(shift) }, status: :created
        end

        def update
          shift = Omni::Shift.for_account(current_workspace.id).find(params[:id])
          unless shift.update(shift_params)
            render json: { error: 'unprocessable_entity', message: shift.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          audit!('report.shift_updated', shift, { name: shift.name })
          render json: { shift: serialize_shift(shift) }
        end

        def destroy
          shift = Omni::Shift.for_account(current_workspace.id).find(params[:id])
          name = shift.name
          shift.destroy!
          audit!('report.shift_deleted', shift, { name: name })
          head :no_content
        end

        def schedules
          scope = Omni::ShiftSchedule.for_account(current_workspace.id)
                                     .includes(:shift, :user)
                                     .order(effective_from: :desc, id: :desc)
          scope = scope.where(user_id: report_scope.restricted_agent_ids) if report_scope.restricted?

          render json: { schedules: scope.map { |schedule| serialize_schedule(schedule) } }
        end

        def create_schedule
          target_user_id = schedule_params[:user_id].to_i
          if report_scope.restricted? && report_scope.restricted_agent_ids.exclude?(target_user_id)
            render json: { error: 'forbidden', message: 'Agent is outside your assigned workgroups' },
                   status: :forbidden
            return
          end

          schedule = Omni::ShiftSchedule.new(schedule_params.merge(account_id: current_workspace.id))
          unless schedule.save
            render json: { error: 'unprocessable_entity', message: schedule.errors.full_messages.join(', ') },
                   status: :unprocessable_entity
            return
          end

          audit!('report.shift_schedule_created', schedule, { shift_id: schedule.shift_id, user_id: schedule.user_id })
          render json: { schedule: serialize_schedule(schedule) }, status: :created
        end

        def destroy_schedule
          schedule = Omni::ShiftSchedule.for_account(current_workspace.id).find(params[:id])
          if report_scope.restricted? && report_scope.restricted_agent_ids.exclude?(schedule.user_id)
            render json: { error: 'forbidden', message: 'Agent is outside your assigned workgroups' },
                   status: :forbidden
            return
          end

          schedule.destroy!
          audit!('report.shift_schedule_deleted', schedule, { shift_id: schedule.shift_id, user_id: schedule.user_id })
          head :no_content
        end

        private

        def require_workspace!
          return if current_workspace.present?

          render json: { error: 'forbidden', message: 'Workspace context required' }, status: :forbidden
        end

        def report_scope
          @report_scope ||= Omni::Reports::ScopeContext.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          )
        end

        def shift_params
          params.permit(:name, :timezone, :start_time, :end_time, :break_allowance_min, :active, days_of_week: [])
        end

        def schedule_params
          params.permit(:shift_id, :user_id, :effective_from, :effective_to)
        end

        def serialize_shift(shift)
          {
            id: shift.id,
            name: shift.name,
            timezone: shift.timezone,
            start_time: shift.start_time,
            end_time: shift.end_time,
            overnight: shift.overnight?,
            break_allowance_min: shift.break_allowance_min,
            days_of_week: shift.days_of_week,
            active: shift.active
          }
        end

        def serialize_schedule(schedule)
          {
            id: schedule.id,
            shift_id: schedule.shift_id,
            shift_name: schedule.shift&.name,
            user_id: schedule.user_id,
            user_name: schedule.user&.name,
            effective_from: schedule.effective_from.iso8601,
            effective_to: schedule.effective_to&.iso8601
          }
        end

        def audit!(action, record, metadata)
          Omni::AuditLog.record!(
            action: action,
            actor_user_id: current_omni_user.id,
            account_id: current_workspace.id,
            target_type: record.class.name,
            target_id: record.id,
            metadata: metadata,
            request: request
          )
        end
      end
    end
  end
end
