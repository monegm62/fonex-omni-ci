# frozen_string_literal: true

module Omni
  # A channel that would create a contact for a number, e-mail or identifier a merge removed
  # gets the surviving contact instead. An existing sender id already moved with the merge.
  module MergedContactIdentity
    private

    def find_contact
      super || Omni::ContactMerge.survivor_for_identity(
        account.id,
        identifier: contact_attributes[:identifier],
        email: contact_attributes[:email],
        phones: [contact_attributes[:phone_number], *Array(contact_attributes[:phone_number_candidates])]
      )
    end
  end
end
