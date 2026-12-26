# frozen_string_literal: true

module Omni
  module Privacy
    # What the screen shows. Names pass the masking switch; the person's data itself is never here.
    class Serializer
      def initialize(account, reader)
        @account = account
        @reader = reader
      end

      def requests(rows)
        contacts = @account.contacts.where(id: ids(rows, 'contact')).index_by(&:id)
        users = ::User.where(id: ids(rows, 'user')).index_by(&:id)
        rows.map do |row|
          record = (row.subject_type == 'contact' ? contacts : users)[row.subject_id]
          name = record ? named(row.subject_type, record) : "##{row.subject_id}"
          request(row).merge(subject: { type: row.subject_type, id: row.subject_id, name: name })
        end
      end

      def holds(rows)
        rows.map do |row|
          { contact_id: row.contact_id, name: named('contact', row.contact), placed_by: row.placed_by&.name,
            created_at: row.created_at.iso8601 }
        end
      end

      def subject(person)
        person.as_json.merge(
          erased: person.erased?, held: person.held?,
          open_request: PrivacyRequest.for_account(@account.id).open.of_subject(person.type, person.id).pick(:kind),
          # The number or address of this contact is on other contacts too: what is kept by number then stays.
          same_address: same_address(person)
        )
      end

      private

      def request(row)
        {
          id: row.id, kind: row.kind, status: row.status, keep_text: row.keep_text?, services: row.failures,
          requested_by: row.requested_by&.name, created_at: row.created_at.iso8601, completed_at: row.completed_at&.iso8601,
          expires_at: row.expires_at&.iso8601, expired: row.export? && row.status == 'completed' && !row.file_ready?,
          can_download: row.file_ready? && row.requested_by_user_id == @reader.id
        }
      end

      def same_address(person)
        return [] unless person.contact? && !person.erased?

        @account.contacts.where(id: ContactIdentity.new(person.record).others_with_same_address).limit(5).map do |contact|
          { id: contact.id, name: named('contact', contact) }
        end
      end

      def named(type, record)
        Subject.new(@account, type, record, mask: mask).label
      end

      def ids(rows, type)
        rows.select { |row| row.subject_type == type }.map(&:subject_id)
      end

      def mask
        @mask ||= Omni::PersonalDataMask.new(Omni::WorkspaceSetting.find_or_initialize_by(account_id: @account.id))
      end
    end
  end
end
