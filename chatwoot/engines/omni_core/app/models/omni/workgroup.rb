# frozen_string_literal: true

module Omni
  class Workgroup < ApplicationRecord
    self.table_name = 'omni.workgroups'

    ROUTING_STRATEGIES = %w[least_busy round_robin skill].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :chatwoot_team, class_name: '::Team', optional: true

    has_many :workgroup_members, class_name: 'Omni::WorkgroupMember', foreign_key: :workgroup_id,
                                 dependent: :destroy, inverse_of: :workgroup
    has_many :members, through: :workgroup_members, source: :user
    has_many :routing_rules, class_name: 'Omni::RoutingRule', foreign_key: :workgroup_id,
                             dependent: :destroy, inverse_of: :workgroup
    has_many :queue_entries, class_name: 'Omni::QueueEntry', foreign_key: :workgroup_id,
                             dependent: :destroy, inverse_of: :workgroup

    validates :name, presence: true, length: { maximum: 120 },
                     uniqueness: { scope: :account_id, case_sensitive: false }
    validates :priority, presence: true,
                         numericality: { only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 10 }
    validates :routing_strategy, presence: true, inclusion: { in: ROUTING_STRATEGIES }
    validates :max_concurrent_conversations,
              numericality: { only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 100 }
    validates :handover_timeout_sec,
              numericality: { only_integer: true, greater_than_or_equal_to: 0, less_than_or_equal_to: 86_400 }

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    before_validation :normalize_name
    after_update_commit -> { Omni::SlaHoursChangedJob.perform_later(account_id) }, if: :saved_change_to_work_availability?

    private

    def normalize_name
      self.name = name.to_s.strip
    end
  end
end
