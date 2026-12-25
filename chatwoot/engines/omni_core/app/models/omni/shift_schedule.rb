# frozen_string_literal: true

module Omni
  class ShiftSchedule < ApplicationRecord
    self.table_name = 'omni.shift_schedules'

    belongs_to :account, class_name: '::Account'
    belongs_to :shift, class_name: 'Omni::Shift'
    belongs_to :user, class_name: '::User'

    validates :effective_from, presence: true
    validate :validate_date_order
    validate :validate_shift_account
    validate :validate_user_workspace_membership
    validate :validate_no_overlapping_schedule

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    def active_on?(date)
      date >= effective_from && (effective_to.nil? || date <= effective_to)
    end

    private

    def validate_date_order
      return unless effective_from && effective_to

      errors.add(:effective_to, 'must be on or after effective_from') if effective_to < effective_from
    end

    def validate_shift_account
      return unless shift && account_id

      errors.add(:shift_id, 'must belong to the same workspace') if shift.account_id != account_id
    end

    def validate_user_workspace_membership
      return unless account_id && user_id

      member = Omni::WorkspaceMembership.active.exists?(account_id: account_id, user_id: user_id)
      errors.add(:user_id, 'must belong to the same workspace') unless member
    end

    def validate_no_overlapping_schedule
      return unless account_id && user_id && effective_from

      scope = self.class.where(account_id: account_id, user_id: user_id)
      scope = scope.where.not(id: id) if persisted?

      tbl = self.class.arel_table
      end_date = effective_to || Date.new(9999, 12, 31)

      overlap = scope.where(tbl[:effective_from].lteq(end_date))
                     .where(tbl[:effective_to].eq(nil).or(tbl[:effective_to].gteq(effective_from)))
                     .exists?

      errors.add(:base, 'Schedule overlaps an existing shift schedule for this agent') if overlap
    end
  end
end
