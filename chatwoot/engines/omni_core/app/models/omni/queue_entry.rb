# frozen_string_literal: true

module Omni
  class QueueEntry < ApplicationRecord
    self.table_name = 'omni.queue_entries'

    STATUSES = %w[queued assigned completed abandoned].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :workgroup, class_name: 'Omni::Workgroup', inverse_of: :queue_entries
    belongs_to :routing_rule, class_name: 'Omni::RoutingRule', optional: true
    belongs_to :assigned_user, class_name: '::User', optional: true

    after_create_commit { Omni::Sla.sync(conversation) }

    validates :status, presence: true, inclusion: { in: STATUSES }
    validates :priority, numericality: { only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 10 }
    validates :enqueued_at, presence: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, -> { where(status: %w[queued assigned]) }
    scope :queued_by_priority, -> { where(status: 'queued').order(priority: :asc, enqueued_at: :asc, id: :asc) }

    def normalized_required_skills
      Array(required_skills).map { |s| s.to_s.strip.downcase }.reject(&:blank?).uniq
    end

    def excluded_ids
      Array(excluded_user_ids).map(&:to_i).uniq
    end
  end
end
