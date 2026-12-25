# frozen_string_literal: true

module Omni
  class NotReadyReason < ApplicationRecord
    self.table_name = 'omni.not_ready_reasons'

    belongs_to :account, class_name: '::Account'

    validates :name, presence: true, length: { maximum: 80 },
                     uniqueness: { scope: :account_id, case_sensitive: false }

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ordered, -> { order(:position, :id) }

    before_validation :normalize_name

    private

    def normalize_name
      self.name = name.to_s.strip
    end
  end
end
