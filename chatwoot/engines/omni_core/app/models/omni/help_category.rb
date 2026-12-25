# frozen_string_literal: true

module Omni
  class HelpCategory < ApplicationRecord
    self.table_name = 'omni.help_categories'

    before_validation do
      self.name = name.to_s.strip
      self.name_ar = name_ar.to_s.strip
    end

    validates :name, presence: true, length: { maximum: 120 }
    validates :name_ar, length: { maximum: 120 }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ordered, -> { order(:position, :id) }

    def name_in(language)
      language == 'ar' && name_ar.present? ? name_ar : name
    end
  end
end
