# frozen_string_literal: true

module Omni
  class AgentState < ApplicationRecord
    self.table_name = 'omni.agent_states'

    STATES = %w[ready not_ready offline disconnected].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :user, class_name: '::User'
    belongs_to :not_ready_reason, class_name: 'Omni::NotReadyReason', optional: true

    validates :state, presence: true, inclusion: { in: STATES }
    validates :user_id, uniqueness: { scope: :account_id }
    validates :since, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ready, -> { where(state: 'ready') }

    def ready?
      state == 'ready'
    end

    def duration_seconds(now: Time.current)
      [(now - since).to_i, 0].max
    end
  end
end
