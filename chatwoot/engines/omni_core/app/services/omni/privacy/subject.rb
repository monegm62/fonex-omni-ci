# frozen_string_literal: true

module Omni
  module Privacy
    # The person of a request, inside one company, as the screen shows them.
    class Subject
      attr_reader :type, :record

      def self.find!(account, type, id)
        record = case type.to_s
                 # An old link to a merged contact leads to the one that stayed.
                 when 'contact' then account.contacts.find_by(id: Omni::ContactMerge.resolve(account.id, id.to_i))
                 # Also somebody who left the company.
                 when 'user' then ::User.find_by(id: Omni::WorkspaceMembership.where(account_id: account.id, user_id: id).select(:user_id))
                 end
        raise ActiveRecord::RecordNotFound unless record

        new(account, type.to_s, record)
      end

      def initialize(account, type, record, mask: nil)
        @account = account
        @type = type
        @record = record
        @mask = mask
      end

      def id = record.id

      def contact? = type == 'contact'

      # What a person types to confirm. A contact without a name is called by its number, address or id.
      def label
        name = record.name.to_s.squish.presence
        return mask.text(name) if name

        contact? ? mask.phone(record.phone_number.presence) || mask.email(record.email.presence) || "##{id}" : "##{id}"
      end

      def named?(typed)
        typed.to_s.squish.unicode_normalize == label.unicode_normalize
      end

      def erased?
        Omni::ErasedSubject.erased?(type, id)
      end

      def held?
        contact? && Omni::PrivacyHold.exists?(contact_id: id)
      end

      def as_json(*)
        { type: type, id: id, name: label, email: mask.email(record.email.presence),
          phone_number: (mask.phone(record.phone_number.presence) if contact?) }
      end

      private

      # The masking switch covers every screen; an export file holds the real values.
      def mask
        @mask ||= Omni::PersonalDataMask.new(Omni::WorkspaceSetting.find_or_initialize_by(account_id: @account.id))
      end
    end
  end
end
