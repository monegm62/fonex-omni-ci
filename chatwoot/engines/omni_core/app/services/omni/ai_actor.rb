# frozen_string_literal: true

module Omni
  # The AI Agent acting in a conversation (Phase 7 S6). It is not a login user:
  # it wraps the Chatwoot AgentBot the agent posts as (Omni::AiAgentBot) and
  # stands in for the `user:` the transfer, ticket and label services take.
  # `id` is nil so every user-id column those services fill stays empty;
  # `audit_metadata` names the agent on events and audit rows instead.
  class AiActor
    NAME_PREFIX = 'AI Agent: '

    attr_reader :agent_bot, :ai_agent_id, :run_id

    # run_id: the omni-ai run this call belongs to; stamped on events so a retry can be recognised.
    def self.for(account:, agent_id:, agent_name:, run_id: nil)
      name = "#{NAME_PREFIX}#{agent_name.to_s.strip}".truncate(255)
      new(agent_bot: Omni::AiAgentBot.bot_for!(account: account, ai_agent_id: agent_id.to_i, name: name),
          ai_agent_id: agent_id.to_i, run_id: run_id.presence&.to_s)
    end

    def initialize(agent_bot:, ai_agent_id:, run_id: nil)
      @agent_bot = agent_bot
      @ai_agent_id = ai_agent_id
      @run_id = run_id
    end

    def name
      agent_bot.name
    end

    def id
      nil
    end

    def audit_metadata
      { 'actor_type' => 'ai_agent', 'actor_name' => name, 'ai_agent_id' => ai_agent_id, 'agent_bot_id' => agent_bot.id,
        'ai_run_id' => run_id }.compact
    end
  end
end
