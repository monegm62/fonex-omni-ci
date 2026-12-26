# frozen_string_literal: true

module Omni
  # Suggestions only: a person decides, and nothing is ever merged from here.
  class ContactDuplicates
    # A number or address held by more than this many contacts is shared (an office, a family).
    SHARED_ABOVE = 2

    def initialize(account:)
      @account = account
      @identities = Omni::ContactIdentities.new(account: account)
    end

    # { other_contact_id => ['phone', 'email'] }
    def for(contact)
      found = Hash.new { |hash, id| hash[id] = [] }
      add(found, contact, 'phone', @identities.phones(contact)) { |value| @identities.holders_of_phone(value) }
      add(found, contact, 'email', @identities.emails(contact)) { |value| @identities.holders_of_email(value) }
      found.except(*Omni::ContactDuplicateRejection.rejected_with(contact.id))
    end

    private

    def add(found, contact, reason, values)
      values.each do |value|
        holders = yield(value)
        next if holders.size > SHARED_ABOVE

        (holders - [contact.id]).each { |id| found[id] |= [reason] }
      end
    end
  end
end
