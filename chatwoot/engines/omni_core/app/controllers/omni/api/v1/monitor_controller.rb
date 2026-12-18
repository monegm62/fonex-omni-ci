# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Supervisor+ Realtime Monitor REST API (Overview, Workgroups [01], Members [02],
      # Interactions [37], and audited Supervisor Resolve / Transfer actions reusing InboxActionService).
      class MonitorController < BaseController
        before_action -> { require_role!('supervisor') }

        rescue_from Omni::InboxActionService::ForbiddenError do |e|
          render json: { error: 'forbidden', message: e.message }, status: :forbidden
        end

        rescue_from Omni::InboxActionService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def overview
          render json: aggregator.overview(media_kind: params[:media_kind])
        end

        def workgroups
          render json: aggregator.workgroups(
            query: params[:q], media_kind: params[:media_kind],
            sort_by: params[:sort_by], sort_dir: params[:sort_dir]
          )
        end

        def members
          render json: aggregator.members(
            query: params[:q], media_kind: params[:media_kind], workgroup_id: params[:workgroup_id],
            sort_by: params[:sort_by], sort_dir: params[:sort_dir]
          )
        end

        def interactions
          render json: interactions_query.execute
        end

        # Supervisor Resolve reusing InboxActionService (🟡 8).
        def resolve_interaction
          conv = interactions_query.accessible_conversation!(params[:id])
          resolved, = action_service.resolve!(conv, supervisor_override: true)
          render json: { interaction: interactions_query.serialize_single(resolved) }
        end

        # Supervisor Transfer reusing InboxActionService -> InboxTransferService (🟡 8).
        def transfer_interaction
          conv = interactions_query.accessible_conversation!(params[:id])
          transferred, = action_service.transfer!(
            conv,
            target_type: params[:target_type],
            target_id: params[:target_id],
            note: params[:note],
            supervisor_override: true
          )
          render json: { interaction: interactions_query.serialize_single(transferred) }
        end

        private

        def aggregator
          @aggregator ||= Omni::MonitorAggregator.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role
          )
        end

        def interactions_query
          @interactions_query ||= Omni::MonitorInteractionsQuery.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, params: params
          )
        end

        def action_service
          @action_service ||= Omni::InboxActionService.new(
            account: current_workspace, user: current_omni_user, role: current_workspace_role, request: request
          )
        end
      end
    end
  end
end
