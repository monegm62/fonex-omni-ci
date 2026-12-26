# frozen_string_literal: true

module Omni
  module Api
    module V1
      class WorkgroupsController < BaseController
        before_action -> { require_role!('supervisor') }, except: %i[index]
        before_action -> { require_role!('agent') }, only: %i[index]

        def index
          scope = visibility_scope.scope_workgroups(Omni::Workgroup.for_account(current_workspace.id))
          scope = apply_filters(scope)
          workgroups = scope.includes(:workgroup_members, :routing_rules).to_a
          sorted = sort_workgroups(workgroups)

          render json: {
            workgroups: sorted.map { |wg| serialize_summary(wg) },
            total: sorted.length,
            filtered_by_assigned: visibility_scope.restricted?
          }
        end

        def show
          workgroup = scoped_workgroup!
          render json: { workgroup: serialize_detail(workgroup) }
        end

        def create
          attrs = workgroup_params
          return unless may_set_channels?(attrs, [])

          workgroup = manager.create!(attrs: attrs, actor: current_omni_user)
          render json: { workgroup: serialize_detail(workgroup) }, status: :created
        end

        def update
          workgroup = scoped_workgroup!
          attrs = workgroup_params
          return unless may_set_channels?(attrs, linked_inbox_ids(workgroup))

          updated = manager.update!(workgroup: workgroup, attrs: attrs, actor: current_omni_user)
          render json: { workgroup: serialize_detail(updated) }
        end

        def destroy
          workgroup = scoped_workgroup!
          manager.destroy!(workgroup: workgroup, actor: current_omni_user)
          render json: { deleted: true, id: workgroup.id }
        rescue Omni::WorkgroupManager::QueuedConversationsError => e
          render json: { error: 'workgroup_has_queued_conversations', message: e.message, queued_count: e.queued_count },
                 status: :unprocessable_entity
        end

        def workspace_members
          memberships = Omni::WorkspaceMembership.active.where(account_id: current_workspace.id).includes(:user).order(:id)
          render json: {
            members: memberships.filter_map do |membership|
              user = membership.user
              next unless user

              {
                user_id: user.id,
                name: user.name,
                email: user.email,
                role: membership.role,
                initials: user_initials(user.name)
              }
            end
          }
        end

        private

        # Channels bring their conversations to the workgroup, so a person limited to their workgroups
        # cannot choose them. The form always sends them: unchanged ones are dropped, not refused.
        def may_set_channels?(attrs, current_ids)
          return true unless visibility_scope.restricted?

          require_role!('admin') if attrs.key?(:inbox_ids) && attrs[:inbox_ids].to_a.map(&:to_i).uniq.sort != current_ids.sort
          attrs.delete(:inbox_ids)
          !performed?
        end

        def linked_inbox_ids(workgroup)
          workgroup.routing_rules.select(&:enabled?).map(&:inbox_id).uniq
        end

        def manager
          @manager ||= Omni::WorkgroupManager.new(account: current_workspace)
        end

        def visibility_scope
          @visibility_scope ||= Omni::WorkgroupVisibilityScope.new(
            account: current_workspace,
            user: current_omni_user,
            role: current_workspace_role
          )
        end

        def scoped_workgroup!
          visibility_scope.scope_workgroups(Omni::Workgroup.for_account(current_workspace.id))
                          .includes(workgroup_members: :user, routing_rules: :inbox)
                          .find(params[:id])
        end

        def apply_filters(scope)
          scope = scope.where(priority: params[:priority].to_i) if params[:priority].present?
          if params[:q].present?
            pattern = "%#{Omni::Workgroup.sanitize_sql_like(params[:q].to_s.strip)}%"
            scope = scope.where(Omni::Workgroup.arel_table[:name].matches(pattern))
          end
          scope
        end

        def sort_workgroups(list)
          dir = params[:dir].to_s.downcase == 'desc' ? -1 : 1
          case params[:sort].to_s
          when 'members'
            list.sort_by { |wg| [dir * wg.workgroup_members.size, wg.name.downcase] }
          when 'name'
            list.sort_by { |wg| wg.name.downcase }.tap { |arr| arr.reverse! if dir == -1 }
          else
            list.sort_by { |wg| [dir * wg.priority, wg.name.downcase] }
          end
        end

        def workgroup_params
          permitted = params.permit(
            :name, :description, :priority, :allow_agent_readiness,
            :routing_strategy, :max_concurrent_conversations, :handover_timeout_sec,
            member_ids: [],
            inbox_ids: [],
            members: [:user_id, :max_concurrent_conversations, :agent_ready, { skills: [] }]
          )
          permitted.to_h.deep_symbolize_keys
        end

        def serialize_summary(workgroup)
          {
            id: workgroup.id,
            name: workgroup.name,
            description: workgroup.description.to_s,
            priority: workgroup.priority,
            allow_agent_readiness: workgroup.allow_agent_readiness,
            routing_strategy: workgroup.routing_strategy,
            max_concurrent_conversations: workgroup.max_concurrent_conversations,
            handover_timeout_sec: workgroup.handover_timeout_sec,
            chatwoot_team_id: workgroup.chatwoot_team_id,
            members_count: workgroup.workgroup_members.size,
            inbox_ids: linked_inbox_ids(workgroup),
            can_manage_hours: can_manage_hours?(workgroup)
          }
        end

        def can_manage_hours?(workgroup)
          return true if Omni::Rbac.at_least?(current_workspace_role, 'admin')
          return false unless Omni::Rbac.at_least?(current_workspace_role, 'supervisor')

          workgroup.workgroup_members.any? { |m| m.user_id == current_omni_user.id }
        end

        def serialize_detail(workgroup)
          serialize_summary(workgroup).merge(
            members: workgroup.workgroup_members.map do |m|
              {
                user_id: m.user_id,
                name: m.user&.name.to_s,
                email: m.user&.email.to_s,
                initials: user_initials(m.user&.name),
                skills: m.normalized_skills,
                max_concurrent_conversations: m.max_concurrent_conversations,
                agent_ready: m.agent_ready,
                last_assigned_at: m.last_assigned_at&.iso8601
              }
            end,
            routing_rules: workgroup.routing_rules.order(:position, :id).map do |r|
              {
                id: r.id,
                name: r.name,
                inbox_id: r.inbox_id,
                priority_override: r.priority_override,
                conditions: r.conditions,
                enabled: r.enabled
              }
            end
          )
        end
      end
    end
  end
end
