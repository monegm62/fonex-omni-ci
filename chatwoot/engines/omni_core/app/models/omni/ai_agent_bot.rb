# frozen_string_literal: true

module Omni
  # Maps an omni-ai AI Agent (by its id in omni-ai) to the Chatwoot AgentBot it
  # acts through in this workspace (Phase 7 S6).
  class AiAgentBot < ApplicationRecord
    self.table_name = 'omni.ai_agent_bots'

    belongs_to :account, class_name: '::Account'
    belongs_to :agent_bot, class_name: '::AgentBot'

    validates :ai_agent_id, presence: true, uniqueness: { scope: :account_id }

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    # Finds or creates the bot; renames it when the agent was renamed in omni-ai.
    def self.bot_for!(account:, ai_agent_id:, name:)
      row = for_account(account.id).includes(:agent_bot).find_by(ai_agent_id: ai_agent_id)
      return rename(row.agent_bot, name) if row

      transaction(requires_new: true) do
        bot = ::AgentBot.create!(account: account, name: name, description: 'AI Agent')
        create!(account: account, ai_agent_id: ai_agent_id, agent_bot: bot).agent_bot
      end
    rescue ActiveRecord::RecordNotUnique, ActiveRecord::RecordInvalid
      for_account(account.id).find_by!(ai_agent_id: ai_agent_id).agent_bot
    end

    def self.ours?(account_id:, agent_bot_id:)
      agent_bot_id.present? && for_account(account_id).exists?(agent_bot_id: agent_bot_id)
    end

    def self.rename(bot, name)
      bot.update!(name: name) if bot.name != name
      bot
    end
    private_class_method :rename
  end
end
