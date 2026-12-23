# frozen_string_literal: true

module Omni
  class TicketSavedFilter < ApplicationRecord
    self.table_name = 'omni.ticket_saved_filters'

    ALLOWED_FILTER_KEYS = %w[
      q ticket_type priority status workgroup_id assignee_id inbox_id
      contact_id due_from due_to unassigned overdue assigned_to_me
      sort_by sort_dir
    ].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :created_by_user, class_name: '::User'

    before_validation :normalize_fields

    validates :name, presence: true, length: { maximum: 120 }
    validate :unique_name_within_scope
    validate :filters_must_be_hash

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :visible_to, lambda { |account_id, user_id|
      for_account(account_id).where(is_shared: true).or(
        for_account(account_id).where(is_shared: false, created_by_user_id: user_id)
      )
    }

    private

    def normalize_fields
      self.name = name.to_s.strip
      raw = filters.is_a?(Hash) ? filters.stringify_keys : {}
      self.filters = raw.slice(*ALLOWED_FILTER_KEYS).reject { |_k, v| v.nil? || v == '' }
    end

    def filters_must_be_hash
      errors.add(:filters, 'must be a JSON object') unless filters.is_a?(Hash)
    end

    def unique_name_within_scope
      return if account_id.blank? || name.blank?

      tbl = self.class.arel_table
      rel = self.class.for_account(account_id).where(is_shared: is_shared)
                .where(tbl[:name].lower.eq(name.downcase))
      rel = rel.where(created_by_user_id: created_by_user_id) unless is_shared?
      rel = rel.where.not(id: id) if persisted?
      errors.add(:name, 'has already been taken') if rel.exists?
    end
  end
end
