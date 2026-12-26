# frozen_string_literal: true

module Omni
  class AgentStateLog < ApplicationRecord
    self.table_name = 'omni.agent_state_logs'

    SOURCES = %w[user supervisor disconnect_timeout login logout member_removed workspace_suspended].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :user, class_name: '::User'
    belongs_to :not_ready_reason, class_name: 'Omni::NotReadyReason', optional: true
    belongs_to :changed_by_user, class_name: '::User', optional: true

    validates :state, presence: true, inclusion: { in: Omni::AgentState::STATES }
    validates :source, presence: true, inclusion: { in: SOURCES }
    validates :started_at, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :open_entries, -> { where(ended_at: nil) }
  end
end
