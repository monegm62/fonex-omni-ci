# frozen_string_literal: true

module Omni
  class WorkgroupMember < ApplicationRecord
    self.table_name = 'omni.workgroup_members'

    belongs_to :workgroup, class_name: 'Omni::Workgroup', inverse_of: :workgroup_members
    belongs_to :user, class_name: '::User'
    include Omni::ListRightsConcern

    validates :user_id, uniqueness: { scope: :workgroup_id }
    validates :max_concurrent_conversations,
              numericality: { only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 100 },
              allow_nil: true

    before_validation :normalize_skills

    def effective_concurrency_cap
      max_concurrent_conversations || workgroup.max_concurrent_conversations
    end

    def normalized_skills
      Array(skills).map { |s| s.to_s.strip.downcase }.reject(&:blank?).uniq
    end

    private

    def normalize_skills
      self.skills = normalized_skills
    end
  end
end
