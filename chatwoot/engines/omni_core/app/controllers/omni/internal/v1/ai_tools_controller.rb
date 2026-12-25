# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /api/omni/internal/v1/ai_tools/:key — omni-ai runs a built-in tool on
      # a real conversation as the AI Agent (Phase 7 S6, design §13). Every call
      # writes an `ai_tool.<key>` audit row naming the agent.
      class AiToolsController < AiBaseController
        def create
          key = params[:key].to_s
          raise ActiveRecord::RecordNotFound unless Omni::AiToolService::KEYS.include?(key)

          conversation
          actor = ai_actor
          return unless actor

          run_tool(key, actor)
        end

        private

        # The tool's writes and their audit row commit together or not at all.
        def run_tool(key, actor)
          result = ActiveRecord::Base.transaction do
            outcome = Omni::AiToolService.new(account: service_account, conversation: conversation, actor: actor,
                                              run_id: params[:run_id], request: request, summary: params[:summary])
                                         .call(key, tool_arguments)
            audit!("ai_tool.#{key}", actor, 'ok' => true)
            outcome
          end
          render json: result
        rescue Omni::AiToolService::ToolError => e
          audit!("ai_tool.#{key}", actor, 'ok' => false, 'error' => e.code)
          render json: { ok: false, error: e.code, message: e.message }.merge(e.details), status: e.status
        end

        def tool_arguments
          raw = params[:arguments]
          raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : {}
        end
      end
    end
  end
end
