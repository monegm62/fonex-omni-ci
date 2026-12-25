# frozen_string_literal: true

module Omni
  # What omni-core knows about a workspace's flows (Phase 8 S5). omni-flows owns the flows and
  # keeps `active` and the Handover Timeout up to date through the internal API.
  class FlowWorkspace < ApplicationRecord
    self.table_name = 'omni.flow_workspaces'

    BOT_NAME = 'Automation'

    belongs_to :account, class_name: '::Account'

    validates :handover_timeout_sec, numericality: { only_integer: true, in: 0..86_400 }

    def self.active?(account_id)
      where(account_id: account_id, active: true).exists?
    end

    # A live flow with trigger out_of_working_hours that serves this channel answers instead of
    # the stock text (omni-flows: General or the channel's own type; Instagram runs Facebook flows).
    def self.owns_out_of_hours?(conversation)
      types = where(account_id: conversation.account_id, active: true).pick(:out_of_hours_flow_types)
      config = types.present? && Omni::InboundDispatcher.channel_config(conversation.inbox_id)
      return false unless config

      channel = Omni::InboundDispatcher.channel_of(conversation, config)
      types.include?('general') || types.include?(channel == 'instagram' ? 'facebook' : channel)
    end

    def self.for_account!(account_id)
      find_by(account_id: account_id) || create_or_find_by!(account_id: account_id)
    end

    # The AgentBot this workspace's flows post as. A bot sender is how reports know a message
    # is not an agent's work; it is never made a conversation's assignee.
    def self.bot_for!(account)
      row = for_account!(account.id)
      existing = row.agent_bot_id && ::AgentBot.find_by(id: row.agent_bot_id)
      return existing if existing

      row.with_lock do
        bot = row.agent_bot_id && ::AgentBot.find_by(id: row.agent_bot_id)
        next bot if bot

        bot = ::AgentBot.create!(account: account, name: BOT_NAME, description: 'Automation Studio flows')
        row.update!(agent_bot_id: bot.id)
        bot
      end
    end
  end
end
