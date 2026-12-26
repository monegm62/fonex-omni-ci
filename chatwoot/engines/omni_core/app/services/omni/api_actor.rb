# frozen_string_literal: true

module Omni
  # A key of the public API acting in the workspace. Like Omni::AiActor it has no user row, so the
  # inbox, ticket and contact services take it, and its rows in the audit log name the key.
  # What it may do is decided at the door, by the key's permissions.
  class ApiActor < Omni::AiActor
    ENV_KEY = 'omni.api_actor'

    def initialize(api_key)
      super(agent_bot: nil, ai_agent_id: nil)
      @api_key = api_key
    end

    def agent_bot
      @agent_bot ||= @api_key.bot!
    end

    delegate :name, to: :@api_key

    def audit_metadata
      { 'actor_type' => 'api_key', 'actor_name' => name, 'api_key_id' => @api_key.id }
    end
  end
end
