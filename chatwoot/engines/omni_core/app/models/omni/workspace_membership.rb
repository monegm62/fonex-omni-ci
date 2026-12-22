# frozen_string_literal: true

module Omni
  class WorkspaceMembership < ApplicationRecord
    self.table_name = 'omni.workspace_memberships'

    ROLES = %w[admin supervisor agent].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :user, class_name: '::User'

    validates :role, inclusion: { in: ROLES }
    validates :user_id, uniqueness: { scope: :account_id }
  end
end
