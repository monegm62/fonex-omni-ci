# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Shared by omni-ai's calls that act in a conversation as an AI Agent
      # (Phase 7 S6): the conversation must belong to the token's workspace
      # (else 404, also when its customer was erased) and the call names the agent it acts for.
      class AiBaseController < BaseController
        MAX_AGENT_NAME = 200
        # Tool arguments and replies carry customer text and contact details.
        LOG_FILTERED_PARAMS = %i[arguments content email phone description summary].freeze

        rescue_from ActionController::ParameterMissing do |e|
          render json: { ok: false, error: 'bad_request', message: e.message }, status: :bad_request
        end

        private

        # The "Parameters:" log line is built from this filter when the action
        # starts, so it is set here rather than in a before_action.
        def process_action(*)
          request.set_header('action_dispatch.parameter_filter',
                             Rails.application.config.filter_parameters + LOG_FILTERED_PARAMS)
          super
        end

        def service_account
          @service_account ||= ::Account.find(service_account_id)
        end

        def conversation
          @conversation ||= ::Conversation.omni_not_erased.find_by!(account_id: service_account_id, id: params.require(:conversation_id))
        end

        # Renders 422 and returns nil when agent_id / agent_name are missing.
        def ai_actor
          agent_id = params[:agent_id].to_s
          agent_name = params[:agent_name].to_s.strip
          unless agent_id.match?(/\A[1-9]\d*\z/) && agent_name.present? && agent_name.length <= MAX_AGENT_NAME
            render json: { ok: false, error: 'invalid_agent', message: 'agent_id and agent_name are required' },
                   status: :unprocessable_entity
            return nil
          end

          Omni::AiActor.for(account: service_account, agent_id: agent_id.to_i, agent_name: agent_name, run_id: params[:run_id])
        end

        def audit!(action, actor, metadata)
          Omni::AuditLog.record!(
            action: action, account_id: service_account_id, target_type: 'Conversation', target_id: conversation.id,
            metadata: actor.audit_metadata.merge('run_id' => params[:run_id].presence&.to_s).merge(metadata).compact,
            request: request
          )
        end
      end
    end
  end
end
