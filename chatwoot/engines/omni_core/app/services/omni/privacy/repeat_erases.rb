# frozen_string_literal: true

module Omni
  module Privacy
    # Compares the list of erased persons outside the database (ErasedList) with a restored database.
    class RepeatErases
      def initialize(run:)
        @run = run
      end

      # => one line for each person who is back
      def call
        ErasedList.entries.flat_map do |entry|
          [entry['subject_id'], *entry['merged_ids']].filter_map { |id| repeat(entry, id) }
        end
      end

      private

      def repeat(entry, id)
        type = entry['subject_type']
        account = ::Account.find_by(id: entry['account_id'])
        return if account.nil? || Omni::ErasedSubject.erased?(type, id)

        subject = Subject.find!(account, type, id)
        # Merged already in this backup: it goes with the contact that stayed.
        return if subject.id != id
        # A number given out again after the restore: this is somebody else.
        return if subject.record.created_at > Time.zone.parse(entry['erased_at'])

        "#{type} #{id} (company #{account.id}): #{@run ? order(account, subject, entry) : 'is back'}"
      rescue ActiveRecord::RecordNotFound
        nil
      end

      def order(account, subject, entry)
        Requests.new(account: account, actor: nil).repeat!(subject, keep_text: entry['keep_text'])
        'erase ordered'
      rescue Refused => e
        "NOT erased, #{e.code}"
      end
    end
  end
end
