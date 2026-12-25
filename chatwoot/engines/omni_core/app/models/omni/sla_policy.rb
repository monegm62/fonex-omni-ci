# frozen_string_literal: true

module Omni
  class SlaPolicy < ApplicationRecord
    self.table_name = 'omni.sla_policies'

    MAX_PER_WORKSPACE = 50
    MAX_MINUTES = 525_600
    PRIORITIES = %w[none low medium high urgent].freeze
    TARGETS = %w[first_response next_response resolution].freeze

    belongs_to :account, class_name: '::Account'

    before_validation do
      self.name = name.to_s.strip
      %i[inbox_ids workgroup_ids].each { |field| self[field] = Array(self[field]).map(&:to_i).uniq }
      self.priorities = Array(priorities).map(&:to_s).uniq
      self.contact_tags = Array(contact_tags).map { |t| t.to_s.strip.downcase }.compact_blank.uniq
    end

    validates :name, presence: true, length: { maximum: 80 }
    validates :first_response_min, :next_response_min, :resolution_min,
              numericality: { only_integer: true, greater_than: 0, less_than_or_equal_to: MAX_MINUTES }, allow_nil: true
    validates :warn_before_min, numericality: { only_integer: true, greater_than: 0, less_than_or_equal_to: MAX_MINUTES }
    validate do
      errors.add(:base, 'at least one target is required') unless TARGETS.any? { |kind| self["#{kind}_min"] }
      errors.add(:priorities, 'is not valid') if (priorities - PRIORITIES).any?
    end

    scope :for_account, ->(account_id) { where(account_id: account_id).order(:position, :id) }

    def matches?(inbox_id:, workgroup_id:, priority:, tags:)
      (inbox_ids.empty? || inbox_ids.include?(inbox_id)) &&
        (workgroup_ids.empty? || workgroup_ids.include?(workgroup_id)) &&
        (priorities.empty? || priorities.include?(priority || 'none')) &&
        (contact_tags.empty? || contact_tags.intersect?(tags))
    end

    # What is fixed on a conversation: a later edit of the policy does not reach it.
    def terms
      attributes.slice('name', 'business_hours', 'warn_before_min', 'notify_warning', 'notify_breach',
                       *TARGETS.map { |kind| "#{kind}_min" })
    end
  end
end
