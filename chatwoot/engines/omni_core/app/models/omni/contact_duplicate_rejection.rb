# frozen_string_literal: true

module Omni
  # A pair a person said is not the same person; kept in id order so one row covers both sides.
  class ContactDuplicateRejection < ApplicationRecord
    self.table_name = 'omni.contact_duplicate_rejections'

    def self.reject!(account_id, one_id, other_id)
      first, second = [one_id, other_id].sort
      return false if first == second

      create_or_find_by!(first_contact_id: first, second_contact_id: second) { |row| row.account_id = account_id }
      true
    end

    def self.rejected_with(contact_id)
      where(first_contact_id: contact_id).pluck(:second_contact_id) +
        where(second_contact_id: contact_id).pluck(:first_contact_id)
    end
  end
end
