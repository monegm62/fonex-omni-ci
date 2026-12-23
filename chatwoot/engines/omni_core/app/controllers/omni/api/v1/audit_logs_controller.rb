# frozen_string_literal: true

module Omni
  module Api
    module V1
      class AuditLogsController < BaseController
        before_action -> { require_role!('admin') }

        def index
          limit = params.fetch(:limit, 50).to_i.clamp(1, 200)
          logs = Omni::AuditLog.where(account_id: current_workspace&.id).recent.limit(limit)
          logs = logs.alerts if params[:alerts].present?

          render json: {
            audit_logs: logs.map do |log|
              {
                id: log.id,
                action: log.action,
                actor_user_id: log.actor_user_id,
                target_type: log.target_type,
                target_id: log.target_id,
                metadata: log.metadata,
                ip_address: log.ip_address,
                created_at: log.created_at.iso8601
              }
            end
          }
        end
      end
    end
  end
end
