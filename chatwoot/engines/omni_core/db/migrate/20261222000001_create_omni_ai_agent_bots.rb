# frozen_string_literal: true

# Phase 7 S6: each omni-ai AI Agent acts in conversations through one Chatwoot
# AgentBot per workspace (message sender, conversation ai_assignee). This table
# maps the omni-ai agent id to that bot, and its unique index stops two
# concurrent replies from creating two bots for the same agent.
class CreateOmniAiAgentBots < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.ai_agent_bots' do |t|
      t.bigint :account_id, null: false
      t.bigint :ai_agent_id, null: false
      t.bigint :agent_bot_id, null: false
      t.timestamps
    end

    add_index 'omni.ai_agent_bots', %i[account_id ai_agent_id], unique: true, name: 'idx_omni_ai_agent_bots_account_agent'
    add_index 'omni.ai_agent_bots', :agent_bot_id, unique: true, name: 'idx_omni_ai_agent_bots_agent_bot'

    add_foreign_key 'omni.ai_agent_bots', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.ai_agent_bots', 'public.agent_bots', column: :agent_bot_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.ai_agent_bots', if_exists: true
  end
end
