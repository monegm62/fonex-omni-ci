# frozen_string_literal: true

module Omni
  # Several actions on the open conversation, run with one click (Omni::MacroRunner).
  class Macro < ApplicationRecord
    self.table_name = 'omni.macros'

    MAX_ACTIONS = 10
    MAX_TEXT = 4000
    MAX_LABELS = 20
    MAX_SNOOZE_MINUTES = 43_200
    MAX_SHARED = 200
    MAX_PRIVATE = 50
    PRIORITIES = %w[low medium high urgent].freeze
    FIELDS = {
      'reply' => %w[text canned_response_id], 'note' => %w[text], 'add_labels' => %w[labels],
      'remove_labels' => %w[labels], 'transfer' => %w[target_type target_id], 'priority' => %w[priority],
      'snooze' => %w[minutes], 'resolve' => []
    }.freeze

    belongs_to :account, class_name: '::Account'

    validates :name, presence: true, length: { maximum: 80 }
    validates :description, length: { maximum: 255 }
    validate :actions_are_complete

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    before_validation do
      self.name = name.to_s.strip
      self.actions = Array(actions).map { |action| clean(action) }
      self.workgroup_ids = shared ? Array(workgroup_ids).map(&:to_i).uniq : []
    end

    private

    # Keeps the known fields only, with the right types.
    def clean(action)
      action = action.to_h.stringify_keys
      type = action['type'].to_s
      out = action.slice(*FIELDS.fetch(type, [])).compact_blank
      %w[canned_response_id target_id minutes].each { |key| out[key] = out[key].to_i if out.key?(key) }
      out['labels'] = Array(out['labels']).map(&:to_s).uniq if out.key?('labels')
      out['text'] = out['text'].to_s if out.key?('text')
      { 'type' => type }.merge(out)
    end

    def actions_are_complete
      return errors.add(:actions, "must hold 1 to #{MAX_ACTIONS} actions") unless actions.size.between?(1, MAX_ACTIONS)

      actions.each_with_index do |action, index|
        errors.add(:actions, "item #{index + 1} is not complete") unless complete?(action)
      end
    end

    def complete?(action)
      case action['type']
      when 'reply' then action['canned_response_id'].present? ^ text?(action)
      when 'note' then text?(action)
      when 'add_labels', 'remove_labels' then action['labels'].to_a.size.between?(1, MAX_LABELS)
      when 'transfer' then %w[agent workgroup].include?(action['target_type']) && action['target_id'].to_i.positive?
      when 'priority' then PRIORITIES.include?(action['priority'])
      when 'snooze' then action['minutes'].to_i.between?(1, MAX_SNOOZE_MINUTES)
      else action['type'] == 'resolve'
      end
    end

    def text?(action)
      action['text'].to_s.strip.present? && action['text'].length <= MAX_TEXT
    end
  end
end
