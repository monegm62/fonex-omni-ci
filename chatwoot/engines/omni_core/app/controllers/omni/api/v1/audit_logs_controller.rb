# frozen_string_literal: true

module Omni
  module Api
    module V1
      # Phase 11 B4: Admin-only filterable, paginated audit log and safe CSV export.
      class AuditLogsController < BaseController
        before_action -> { require_role!('admin') }

        def index
          render json: Omni::AuditLogQueryService.new(
            account: current_workspace,
            params: filter_params
          ).paginate
        end

        def export
          result = Omni::AuditLogExportService.new(
            account: current_workspace,
            user: current_omni_user,
            request: request
          ).export(params: filter_params)

          response.set_header('X-Omni-Export-Total', result[:total].to_s)
          response.set_header('X-Omni-Export-Exported', result[:exported].to_s)
          response.set_header('X-Omni-Export-Truncated', result[:truncated].to_s)
          response.set_header('X-Omni-Export-Limit', result[:limit].to_s)

          send_data result[:content],
                    filename: result[:filename],
                    type: result[:content_type],
                    disposition: 'attachment'
        end

        private

        def filter_params
          # NOTE: Rails reserves params[:action] for the controller action name ('index'/'export'),
          # so query-string ?action=... is read from request.query_parameters['action'].
          {
            alerts: params[:alerts],
            limit: params[:limit],
            page: params[:page],
            per_page: params[:per_page],
            actor: params[:actor],
            actor_id: params[:actor_id],
            action_name: request.query_parameters['action'].presence || params[:action_type].presence,
            from: params[:from],
            to: params[:to]
          }
        end
      end
    end
  end
end
