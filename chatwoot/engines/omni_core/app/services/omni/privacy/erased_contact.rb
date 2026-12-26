# frozen_string_literal: true

module Omni
  module Privacy
    # What every step of a contact's erase needs.
    class ErasedContact
      attr_reader :request, :account, :contact_id, :data

      def initialize(request)
        @request = request
        @account = request.account
        @contact_id = request.subject_id
        @data = request.subject_data
      end

      def conversations
        ::Conversation.where(account_id: account.id, contact_id: contact_id)
      end

      def erased_at
        @erased_at ||= Omni::ErasedSubject.where(subject_type: 'contact', subject_id: contact_id).pick(:erased_at)
      end

      def pseudonym
        @pseudonym ||= Omni::Privacy.pseudonym('contact', contact_id, account)
      end

      # The text itself, without the person, when the Admin keeps it; otherwise `instead`.
      def text(value, instead: nil)
        return value if value.blank?

        request.keep_text? ? scrub(value) : instead
      end

      def scrub(value)
        scrubber.text(value)
      end

      private

      def scrubber
        @scrubber ||= Scrubber.new(names: names, pseudonym: pseudonym)
      end

      # Also the parts of a name: "Dear Mona" names Mona Demo.
      def names
        full = data['names'].to_a
        full + full.flat_map { |name| name.split(/\s+/).select { |part| part.length >= 3 } }
      end
    end
  end
end
