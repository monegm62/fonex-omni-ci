# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Shared macros belong to Supervisor and above, private ones to their owner (Agent and above).
      class MacrosController < BaseController
        before_action -> { require_role!('agent') }

        rescue_from Omni::MacroRunner::BlockedError do |e|
          render json: { error: 'macro_blocked', message: e.message, reasons: e.reasons }, status: :unprocessable_entity
        end

        rescue_from Omni::MacroRunner::ConflictError do |e|
          render json: { error: 'conflict', message: e.message }, status: :conflict
        end

        # `scope=manage` is the management screen: every shared macro. Otherwise what the caller may run.
        def index
          if params[:scope] == 'manage'
            require_role!('supervisor')
            return if performed?

            macros = all_macros.where(shared: true)
          else
            macros = runnable
          end
          render json: { macros: macros.order(:name, :id).map { |m| serialize(m) } }
        end

        def options
          render json: {
            labels: catalog.labels.values.map { |l| { slug: l.slug, title: l.title, color: l.color } },
            canned_responses: catalog.canned_responses.values.map { |c| c.slice(:id, :short_code, :content) },
            workgroups: catalog.workgroups.map { |id, name| { id: id, name: name } },
            agents: catalog.agents.map { |id, name| { id: id, name: name } }
          }
        end

        def create
          shared = ActiveModel::Type::Boolean.new.cast(params[:shared]) == true
          return forbid_shared if shared && !supervisor?

          macro = Omni::Macro.new(account: current_workspace, shared: shared, created_by_id: current_omni_user.id)
          return refuse('limit_reached') if at_limit?(shared)

          save!(macro, :created)
        end

        def update
          macro = find_own!
          save!(macro, :ok) if macro
        end

        def destroy
          macro = find_own!
          return unless macro

          macro.destroy!
          audit!('macro.deleted', macro)
          head :no_content
        end

        def run
          key = params[:idempotency_key].to_s
          return refuse('idempotency_key_required') unless key.length.between?(8, 64)

          conversation = Omni::InboxQueryService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          ).accessible_relation.find(params[:id])
          runner = Omni::MacroRunner.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
          render json: runner.run!(runnable.find(params[:macro_id]), conversation, key: key)
        end

        private

        def all_macros
          Omni::Macro.for_account(current_workspace.id)
        end

        # The caller's private macros, and the shared ones of everybody or of the caller's workgroups.
        def runnable
          mine = all_macros.where(shared: false, created_by_id: current_omni_user.id)
          workgroup_ids = Omni::WorkgroupMember.joins(:workgroup).where(
            user_id: current_omni_user.id, Omni::Workgroup.table_name => { account_id: current_workspace.id }
          ).pluck(:workgroup_id)
          shared = all_macros.where(shared: true)
                             .where("workgroup_ids = '{}' OR workgroup_ids && ARRAY[?]::bigint[]", workgroup_ids)
          mine.or(shared)
        end

        # The macro the caller may change; renders the refusal and returns nil otherwise.
        def find_own!
          macro = all_macros.find(params[:id])
          raise ActiveRecord::RecordNotFound if !macro.shared && macro.created_by_id != current_omni_user.id
          return macro unless macro.shared && !supervisor?

          forbid_shared
          nil
        end

        def save!(macro, status)
          attrs = params.permit(:name, :description, workgroup_ids: []).to_h
          attrs['actions'] = Array(params[:actions]).grep(ActionController::Parameters).map(&:to_unsafe_h) if params.key?(:actions)
          macro.assign_attributes(attrs)
          macro.validate!
          return refuse('broken_reference', reasons: catalog.broken(macro)) if catalog.broken(macro).any?

          macro.save!
          audit!(status == :created ? 'macro.created' : 'macro.updated', macro)
          render json: { macro: serialize(macro) }, status: status
        end

        def at_limit?(shared)
          return all_macros.where(shared: true).count >= Omni::Macro::MAX_SHARED if shared

          all_macros.where(shared: false, created_by_id: current_omni_user.id).count >= Omni::Macro::MAX_PRIVATE
        end

        def serialize(macro)
          {
            id: macro.id, name: macro.name, description: macro.description, shared: macro.shared,
            workgroup_ids: macro.workgroup_ids, broken: catalog.broken(macro),
            actions: macro.actions.map { |a| a.merge('detail' => catalog.detail(a)) }
          }
        end

        def catalog
          @catalog ||= Omni::MacroCatalog.new(current_workspace)
        end

        def supervisor?
          Omni::Rbac.at_least?(current_workspace_role, 'supervisor')
        end

        def forbid_shared
          render json: { error: 'forbidden', message: "Shared macros need at least the 'supervisor' role" }, status: :forbidden
        end

        def refuse(code, extra = {})
          render json: { error: code, message: code.humanize }.merge(extra), status: :unprocessable_entity
        end

        def audit!(action, macro)
          return unless macro.shared

          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'Macro', target_id: macro.id, metadata: { name: macro.name }, request: request
          )
        end
      end
    end
  end
end
