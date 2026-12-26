# frozen_string_literal: true

module Omni
  # The record of one merge: who, when, the removed contact as it was, and what moved. It is also
  # the "merged into" link that leads an old id, number, e-mail or identifier to the survivor.
  class ContactMerge < ApplicationRecord
    self.table_name = 'omni.contact_merges'

    scope :for_account, ->(account_id) { where(account_id: account_id) }

    def self.resolve(account_id, contact_id)
      for_account(account_id).where(removed_contact_id: contact_id).pick(:surviving_contact_id) || contact_id
    end

    def self.survivor_for_identity(account_id, identifier: nil, email: nil, phones: [])
      wanted = { 'identifier' => [identifier], 'email' => [email&.downcase], 'phone_number' => Array(phones) }
      wanted.each do |key, values|
        values = values.compact_blank
        next if values.empty?

        id = for_account(account_id).where("snapshot -> 'contact' ->> ? IN (?)", key, values)
                                    .order(:id).pick(:surviving_contact_id)
        return ::Contact.find_by(account_id: account_id, id: id) if id
      end
      nil
    end
  end
end
