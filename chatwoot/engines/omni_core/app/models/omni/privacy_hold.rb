# frozen_string_literal: true

module Omni
  # A legal hold: this contact may not be erased, deleted or lost in a merge.
  class PrivacyHold < ApplicationRecord
    self.table_name = 'omni.privacy_holds'

    belongs_to :contact, class_name: '::Contact'
    belongs_to :placed_by, class_name: '::User', foreign_key: :placed_by_user_id, optional: true, inverse_of: false

    # Two contacts became one: a hold on either covers the one that stays.
    def self.follow!(from, to)
      return unless (hold = find_by(contact_id: from))

      exists?(contact_id: to) ? hold.destroy! : hold.update!(contact_id: to)
    end
  end
end
