# frozen_string_literal: true

module Omni
  module Api
    module V1
      class RoutingController < BaseController
        before_action -> { require_role!('supervisor') }, except: %i[queue_index]
        before_action -> { require_role!('agent') }, only: %i[queue_index]
        # A rule decides whose conversations a person limited to their workgroups can read.
        before_action -> { require_role!('admin') if visibility_scope.restricted? }, only: %i[rules_create rules_update rules_destroy]

        def rules_index
          rules = visibility_scope.scope_routing_rules(Omni::RoutingRule.for_account(current_workspace.id))
                                  .includes(:workgroup, :inbox)
                                  .order(:position, :id)
          render json: { rules: rules.map { |r| serialize_rule(r) } }
        end

        def rules_create
          inbox = ::Inbox.where(account_id: current_workspace.id).find(params[:inbox_id])
          workgroup = Omni::Workgroup.for_account(current_workspace.id).find(params[:workgroup_id])
          rule = create_routing_rule!(inbox, workgroup)
          inbox.update!(enable_auto_assignment: false) if inbox.enable_auto_assignment?
          Omni::InboxMembershipSync.new(account: current_workspace).sync!
          log_rule_audit('routing_rule.created', rule.id, rule.name)
          render json: { rule: serialize_rule(rule) }, status: :created
        end

        def rules_update
          rule = Omni::RoutingRule.for_account(current_workspace.id).find(params[:id])
          apply_rule_updates!(rule)
          rule.save!
          Omni::InboxMembershipSync.new(account: current_workspace).sync!
          log_rule_audit('routing_rule.updated', rule.id, rule.name)
          render json: { rule: serialize_rule(rule) }
        end

        def rules_destroy
          rule = Omni::RoutingRule.for_account(current_workspace.id).find(params[:id])
          rule_id = rule.id
          rule_name = rule.name
          rule.destroy!
          Omni::InboxMembershipSync.new(account: current_workspace).sync!
          log_rule_audit('routing_rule.deleted', rule_id, rule_name)
          render json: { deleted: true, id: rule_id }
        end

        def queue_index
          scope = visibility_scope.scope_queue_entries(Omni::QueueEntry.for_account(current_workspace.id))
          scope = scope.where(status: params[:status].to_s) if params[:status].present?
          scope = scope.where(workgroup_id: params[:workgroup_id].to_i) if params[:workgroup_id].present?
          entries = scope.order(priority: :asc, enqueued_at: :asc, id: :asc).limit(100)
                         .includes(:workgroup, :assigned_user)

          render json: {
            queue_entries: entries.map { |e| serialize_entry(e) },
            filtered_by_assigned: visibility_scope.restricted?
          }
        end

        def dispatch_now
          engine = Omni::RoutingEngine.new(account: current_workspace)
          if params[:conversation_id].present?
            conv = dispatchable_conversations.find(params[:conversation_id])
            wg = params[:workgroup_id].present? ? visible_workgroups.find(params[:workgroup_id]) : nil
            queued_before = Omni::QueueEntry.for_account(current_workspace.id).where(conversation_id: conv.id).active.pick(:id)
            entry = engine.route_conversation!(conv, workgroup: wg)
            log_dispatch_audit(conv, entry) if entry && entry.id != queued_before
            return render json: { queue_entry: entry ? serialize_entry(entry) : nil }
          end

          assigned = dispatch_workgroups(engine)
          render json: { dispatched: assigned }
        end

        private

        def create_routing_rule!(inbox, workgroup)
          Omni::RoutingRule.create!(
            account: current_workspace,
            inbox: inbox,
            workgroup: workgroup,
            name: params[:name].presence || "#{workgroup.name} — #{inbox.name}",
            conditions: normalized_conditions(params[:conditions]),
            priority_override: params[:priority_override].presence&.to_i,
            position: params[:position].to_i,
            enabled: params[:enabled].nil? || ActiveModel::Type::Boolean.new.cast(params[:enabled])
          )
        end

        def dispatch_workgroups(engine)
          return engine.drain_workgroup!(visible_workgroups.find(params[:workgroup_id])) if params[:workgroup_id].present?

          visible_workgroups.order(priority: :asc).sum { |group| engine.drain_workgroup!(group) }
        end

        def visible_workgroups
          visibility_scope.scope_workgroups(Omni::Workgroup.for_account(current_workspace.id))
        end

        def dispatchable_conversations
          return ::Conversation.where(account_id: current_workspace.id) unless visibility_scope.restricted?

          Omni::InboxQueryService.new(account: current_workspace, user: current_omni_user, role: current_workspace_role)
                                 .accessible_relation
        end

        def apply_rule_updates!(rule)
          rule.name = params[:name].to_s.strip if params.key?(:name)
          rule.position = params[:position].to_i if params.key?(:position)
          rule.enabled = ActiveModel::Type::Boolean.new.cast(params[:enabled]) if params.key?(:enabled)
          rule.priority_override = params[:priority_override].presence&.to_i if params.key?(:priority_override)
          rule.conditions = normalized_conditions(params[:conditions]) if params.key?(:conditions)
          assign_rule_workgroup!(rule)
        end

        def assign_rule_workgroup!(rule)
          return if params[:workgroup_id].blank?

          rule.workgroup = Omni::Workgroup.for_account(current_workspace.id).find(params[:workgroup_id])
        end

        def normalized_conditions(raw)
          return {} unless raw.is_a?(ActionController::Parameters) || raw.is_a?(Hash)

          hash = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
          hash.stringify_keys.slice('locale', 'channel_tag', 'required_skills')
        end

        def visibility_scope
          @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(
            account: current_workspace,
            user: current_omni_user,
            role: current_workspace_role
          )
        end

        def serialize_rule(rule)
          {
            id: rule.id,
            name: rule.name,
            inbox_id: rule.inbox_id,
            inbox_name: rule.inbox&.name,
            workgroup_id: rule.workgroup_id,
            workgroup_name: rule.workgroup&.name,
            priority_override: rule.priority_override,
            effective_priority: rule.effective_priority,
            conditions: rule.conditions,
            position: rule.position,
            enabled: rule.enabled
          }
        end

        def serialize_entry(entry)
          {
            id: entry.id,
            conversation_id: entry.conversation_id,
            workgroup_id: entry.workgroup_id,
            workgroup_name: entry.workgroup&.name,
            status: entry.status,
            priority: entry.priority,
            required_skills: entry.normalized_required_skills,
            assigned_user_id: entry.assigned_user_id,
            assigned_user_name: entry.assigned_user&.name,
            handover_count: entry.handover_count,
            enqueued_at: entry.enqueued_at.iso8601,
            assigned_at: entry.assigned_at&.iso8601,
            handover_deadline_at: entry.handover_deadline_at&.iso8601
          }
        end

        def log_rule_audit(action, rule_id, rule_name)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Omni::RoutingRule', target_id: rule_id, metadata: { name: rule_name }, request: request
          )
        end

        def log_dispatch_audit(conversation, entry)
          Omni::AuditLog.record!(
            action: 'inbox.conversation_transferred', actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Conversation', target_id: conversation.id,
            metadata: { workgroup_id: entry.workgroup_id }, request: request
          )
        end
      end
    end
  end
end
