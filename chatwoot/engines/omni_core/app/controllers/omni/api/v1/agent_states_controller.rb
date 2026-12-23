# frozen_string_literal: true

module Omni
  module Api
    module V1
      class AgentStatesController < BaseController
        before_action -> { require_role!('supervisor') }, only: %i[index set_offline]

        rescue_from Omni::AgentStateService::TransitionError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def show_me
          state = state_service.current_state(user: current_omni_user)
          render json: {
            agent_state: serialize_state(state),
            not_ready_reasons: serialized_reasons,
            workgroups: my_workgroup_readiness
          }
        end

        def update_me
          current = state_service.current_state(user: current_omni_user)
          raw_wg = params[:workgroup_readiness]
          readiness_map = raw_wg.respond_to?(:to_unsafe_h) ? raw_wg.to_unsafe_h : nil
          target_state = params[:state].presence || current.state
          reason_id = params.key?(:not_ready_reason_id) ? params[:not_ready_reason_id] : current.not_ready_reason_id
          return if release_confirmation_required?(current, target_state)

          updated = state_service.transition!(
            user: current_omni_user,
            state: target_state,
            not_ready_reason_id: reason_id,
            source: 'user',
            changed_by: current_omni_user,
            workgroup_readiness: readiness_map
          )
          render json: {
            agent_state: serialize_state(updated),
            workgroups: my_workgroup_readiness
          }
        end

        def heartbeat
          state = state_service.heartbeat!(user: current_omni_user)
          render json: {
            agent_state: serialize_state(state),
            server_time: Time.current.iso8601
          }
        end

        def index
          scope = visibility_scope.scope_agent_states(Omni::AgentState.for_account(current_workspace.id))
          states = scope.includes(:user, :not_ready_reason).order(:user_id)
          render json: {
            agent_states: states.map { |s| serialize_state(s) },
            filtered_by_assigned: visibility_scope.restricted?
          }
        end

        def set_offline
          target_user = ::User.find(params[:user_id])
          ensure_workspace_member!(target_user)
          return unless ensure_target_visible!(target_user)

          updated = state_service.transition!(
            user: target_user,
            state: 'offline',
            source: 'supervisor',
            changed_by: current_omni_user
          )
          Omni::AuditLog.record!(
            action: 'agent.set_offline', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'User', target_id: target_user.id, metadata: { target_email: target_user.email }, request: request
          )
          render json: { agent_state: serialize_state(updated) }
        end

        def logs
          scope = Omni::AgentStateLog.for_account(current_workspace.id).includes(:user, :not_ready_reason)
          scope = scope_logs_for_role(scope)
          return unless scope

          records = scope.order(started_at: :desc, id: :desc).limit(100)
          render json: { logs: records.map { |log| serialize_log(log) } }
        end

        private

        # Going Offline gives the agent's open conversations back to the
        # queue, so the agent confirms first (field feedback A7): without
        # confirm_release the request is refused with the list.
        def release_confirmation_required?(current, target_state)
          return false unless target_state.to_s == 'offline' && current.state != 'offline'
          return false if ActiveModel::Type::Boolean.new.cast(params[:confirm_release])

          # Only the conversations the release really gives back are listed.
          open = Omni::RoutingEngine.new(account: current_workspace).releasable_conversations_for(current_omni_user)
          return false if open.empty?

          render json: {
            error: 'open_conversations', message: 'Open conversations will be released to the queue',
            open_conversations_count: open.size,
            conversations: open.first(20).map do |conversation|
              { id: conversation.id, display_id: conversation.display_id, contact_name: conversation.contact&.name }
            end
          }, status: :conflict
          true
        end

        def state_service
          @state_service ||= Omni::AgentStateService.new(account: current_workspace)
        end

        def visibility_scope
          @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(
            account: current_workspace,
            user: current_omni_user,
            role: current_workspace_role
          )
        end

        def ensure_workspace_member!(user)
          exists = Omni::WorkspaceMembership.active.exists?(account_id: current_workspace.id, user_id: user.id) ||
                   ::AccountUser.exists?(account_id: current_workspace.id, user_id: user.id)
          raise ActiveRecord::RecordNotFound unless exists
        end

        def ensure_target_visible!(user)
          return true unless visibility_scope.restricted?

          return true if visible_peer_user_ids.include?(user.id) || user.id == current_omni_user.id

          render json: { error: 'forbidden', message: 'Target member is outside your assigned workgroups' },
                 status: :forbidden
          false
        end

        def visible_peer_user_ids
          @visible_peer_user_ids ||= Omni::WorkgroupMember
                                     .where(workgroup_id: visibility_scope.visible_workgroup_ids)
                                     .distinct.pluck(:user_id)
        end

        def scope_logs_for_role(scope)
          return scope.where(user_id: current_omni_user.id) unless Omni::Rbac.at_least?(current_workspace_role, 'supervisor')

          if params[:user_id].present?
            target_id = params[:user_id].to_i
            if visibility_scope.restricted? && !visible_peer_user_ids.include?(target_id) && target_id != current_omni_user.id
              render json: { error: 'forbidden', message: 'Target member is outside your assigned workgroups' }, status: :forbidden
              return nil
            end
            return scope.where(user_id: target_id)
          end

          visibility_scope.restricted? ? scope.where(user_id: visible_peer_user_ids + [current_omni_user.id]) : scope
        end

        def serialized_reasons
          Omni::NotReadyReason.for_account(current_workspace.id).ordered
                              .map { |r| { id: r.id, name: r.name, position: r.position } }
        end

        def my_workgroup_readiness
          Omni::WorkgroupMember.joins(:workgroup).where(user_id: current_omni_user.id)
                               .where(Omni::Workgroup.table_name => { account_id: current_workspace.id })
                               .includes(:workgroup).map do |m|
            { workgroup_id: m.workgroup_id, workgroup_name: m.workgroup.name,
              allow_agent_readiness: m.workgroup.allow_agent_readiness, agent_ready: m.agent_ready }
          end
        end

        def serialize_state(record)
          {
            user_id: record.user_id, user_name: record.user&.name, state: record.state,
            not_ready_reason_id: record.not_ready_reason_id, not_ready_reason_name: record.not_ready_reason&.name,
            since: record.since.iso8601, duration_sec: record.duration_seconds,
            last_heartbeat_at: record.last_heartbeat_at&.iso8601, disconnected_at: record.disconnected_at&.iso8601
          }
        end

        def serialize_log(log)
          {
            id: log.id, user_id: log.user_id, user_name: log.user&.name,
            previous_state: log.previous_state, state: log.state,
            not_ready_reason_id: log.not_ready_reason_id,
            reason_name: log.reason_name_snapshot || log.not_ready_reason&.name,
            source: log.source, changed_by_user_id: log.changed_by_user_id,
            started_at: log.started_at.iso8601, ended_at: log.ended_at&.iso8601, duration_sec: log.duration_sec
          }
        end
      end
    end
  end
end
