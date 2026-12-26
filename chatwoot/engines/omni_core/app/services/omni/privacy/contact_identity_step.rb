# frozen_string_literal: true

module Omni
  module Privacy
    # The contact itself, in one transaction. Runs again at the end, for what a job that was already running
    # added to the old contact.
    class ContactIdentityStep
      EMPTY = {
        name: '', middle_name: '', last_name: '', email: nil, phone_number: nil, identifier: nil, location: '', country_code: '',
        custom_attributes: {}, last_activity_at: nil, company_id: nil
      }.freeze

      def initialize(request)
        @request = request
        @account = request.account
      end

      def call
        subject = ::ActiveRecord::Base.transaction do
          contact = @account.contacts.lock.find_by(id: @request.subject_id)
          raise Refused, 'not_found' unless contact
          raise Refused, 'legal_hold' if Omni::PrivacyHold.exists?(contact_id: contact.id)

          erase!(contact)
        end
        # Before a step is counted as done: a restored backup must know of this erase.
        ErasedList.write!(subject, @request)
        Files.delete!('Contact', [@request.subject_id])
      end

      private

      def erase!(contact)
        @request.update!(subject_data: ContactIdentity.new(contact).to_h) if @request.subject_encrypted.blank?
        # Its links lead an old number, address or id to this contact.
        Omni::ContactMerge.where(surviving_contact_id: contact.id).delete_all
        Omni::ContactDuplicateRejection.where(first_contact_id: contact.id).or(
          Omni::ContactDuplicateRejection.where(second_contact_id: contact.id)
        ).delete_all
        forget_addresses!(contact)
        empty!(contact)
        Omni::ErasedSubject.create_with(privacy_request_id: @request.id, account_id: @account.id, erased_at: Time.current)
                           .find_or_create_by!(subject_type: 'contact', subject_id: contact.id)
      end

      # The next message from the same number, account or browser finds no link and starts a new contact.
      def forget_addresses!(contact)
        contact.contact_inboxes.where.not('source_id LIKE ?', "#{ErasedSource::PREFIX}%").ids.each do |id|
          ::ContactInbox.where(id: id).update_all(
            source_id: "#{ErasedSource::PREFIX}#{SecureRandom.uuid}", pubsub_token: ::ContactInbox.generate_unique_secure_token,
            hmac_verified: false, updated_at: Time.current
          )
        end
      end

      def empty!(contact)
        ::ActsAsTaggableOn::Tagging.where(taggable_type: 'Contact', taggable_id: contact.id).delete_all
        # From here on the database keeps the row as it is (trigger trg_omni_keep_erased_contact).
        ::Contact.where(id: contact.id).update_all(
          **EMPTY, name: Omni::Privacy.pseudonym('contact', contact.id, @account),
                   additional_attributes: { 'erased_at' => Time.current.iso8601 }, updated_at: Time.current
        )
      end
    end
  end
end
