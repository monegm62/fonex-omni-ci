# frozen_string_literal: true

module Omni
  class RoutingRule < ApplicationRecord
    self.table_name = 'omni.routing_rules'

    belongs_to :account, class_name: '::Account'
    belongs_to :inbox, class_name: '::Inbox'
    belongs_to :workgroup, class_name: 'Omni::Workgroup', inverse_of: :routing_rules

    validates :name, presence: true, length: { maximum: 120 }
    validates :priority_override,
              numericality: { only_integer: true, greater_than_or_equal_to: 1, less_than_or_equal_to: 10 },
              allow_nil: true

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :enabled_rules, -> { where(enabled: true).order(:position, :id) }

    def effective_priority
      priority_override || workgroup.priority
    end

    def required_skills
      Array((conditions || {})['required_skills']).map { |s| s.to_s.strip.downcase }.reject(&:blank?).uniq
    end

    # The first enabled rule of the inbox that matches, as routing picks it.
    def self.matching(conversation)
      for_account(conversation.account_id).where(inbox_id: conversation.inbox_id)
                                          .enabled_rules.includes(:workgroup)
                                          .find { |rule| rule.matches_conversation?(conversation) }
    end

    # Whose working hours apply: the workgroup holding the chat, else the one routing would pick.
    # A resolved chat is routed afresh on reopen, so there the rule comes first.
    def self.workgroup_for(conversation)
      team = conversation.team_id &&
             Omni::Workgroup.for_account(conversation.account_id).find_by(chatwoot_team_id: conversation.team_id)
      return team if team && !conversation.resolved?

      matching(conversation)&.workgroup || team
    end

    def matches_conversation?(conversation)
      cond = conditions.is_a?(Hash) ? conditions : {}
      attrs = conversation.additional_attributes.is_a?(Hash) ? conversation.additional_attributes : {}

      return false if cond['locale'].present? && !attrs['visitor_locale'].to_s.casecmp?(cond['locale'].to_s)
      return false if cond['channel_tag'].present? && !attrs['channel_tag'].to_s.casecmp?(cond['channel_tag'].to_s)

      true
    end
  end
end
