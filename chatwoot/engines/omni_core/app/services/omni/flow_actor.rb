# frozen_string_literal: true

module Omni
  # A flow acting in a conversation: like Omni::AiActor (no user row) with its own bot and audit
  # metadata, so handover, label, ticket and note services take it as they take an AI Agent.
  class FlowActor < Omni::AiActor
    def self.for(account:, run_id:)
      new(agent_bot: Omni::FlowWorkspace.bot_for!(account), ai_agent_id: nil, run_id: run_id.presence&.to_s)
    end

    def audit_metadata
      { 'actor_type' => 'flow', 'actor_name' => name, 'agent_bot_id' => agent_bot.id, 'flow_run_id' => run_id }.compact
    end
  end
end
