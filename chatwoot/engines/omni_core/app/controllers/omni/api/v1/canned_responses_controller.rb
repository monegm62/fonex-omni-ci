# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CannedResponsesController < BaseController
        before_action -> { require_role!('supervisor') }, only: %i[create update destroy]
        before_action -> { require_role!('agent') }, only: %i[index]

        def index
          rel = ::CannedResponse.where(account_id: current_workspace.id)
          q = params[:q].to_s.strip
          if q.present?
            pattern = "%#{::CannedResponse.sanitize_sql_like(q)}%"
            tbl = ::CannedResponse.arel_table
            rel = rel.where(tbl[:short_code].matches(pattern).or(tbl[:content].matches(pattern)))
                     .order_by_search(q)
          else
            rel = rel.order(:short_code)
          end
          render json: { canned_responses: rel.limit(100).map { |r| serialize_response(r) } }
        end

        def create
          rec = ::CannedResponse.create!(
            account: current_workspace, short_code: params[:short_code].to_s.strip, content: params[:content].to_s
          )
          record_audit!('canned_response.created', rec)
          render json: { canned_response: serialize_response(rec) }, status: :created
        end

        def update
          rec = ::CannedResponse.find_by!(account_id: current_workspace.id, id: params[:id])
          rec.update!(params.permit(:short_code, :content))
          record_audit!('canned_response.updated', rec)
          render json: { canned_response: serialize_response(rec) }
        end

        def destroy
          rec = ::CannedResponse.find_by!(account_id: current_workspace.id, id: params[:id])
          rec.destroy!
          record_audit!('canned_response.deleted', rec)
          head :no_content
        end

        private

        def serialize_response(rec)
          {
            id: rec.id, short_code: rec.short_code, content: rec.content,
            created_at: rec.created_at.iso8601, updated_at: rec.updated_at.iso8601
          }
        end

        def record_audit!(action, rec)
          Omni::AuditLog.record!(
            action: action, actor_user_id: current_omni_user.id, account_id: current_workspace.id,
            target_type: 'CannedResponse', target_id: rec.id, metadata: { short_code: rec.short_code },
            request: request
          )
        end
      end
    end
  end
end
