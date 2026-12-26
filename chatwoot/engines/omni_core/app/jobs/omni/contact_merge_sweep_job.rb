# frozen_string_literal: true

module Omni
  # A message being saved while two contacts were merged may still point at the removed one.
  class ContactMergeSweepJob < ApplicationJob
    queue_as :low

    def perform(merge_id)
      record = Omni::ContactMerge.find_by(id: merge_id)
      return unless record

      account = ::Account.find(record.account_id)
      Omni::ContactMerger.new(account: account, user: nil)
                         .move_references(record.removed_contact_id, record.surviving_contact_id)
    end
  end
end
