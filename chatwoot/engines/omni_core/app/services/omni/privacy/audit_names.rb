# frozen_string_literal: true

module Omni
  module Privacy
    # Audit rows are never changed. The names and addresses of a person that older rows hold are left out on the
    # screen and in the CSV once that person was erased; a contact that is still there is named from its own row.
    class AuditNames
      NAMES = %w[name email target_email to_email phone_number actor_name].freeze
      # Their target id is an import or the company.
      NOT_ONE_CONTACT = %w[contact.import_started contact.exported].freeze

      def initialize(account, rows)
        contacts = rows.select { |row| contact?(row) }.map { |row| row.target_id.to_i }.uniq
        users = rows.filter_map { |row| user_of(row) }.uniq
        @erased_contacts = Omni::ErasedSubject.among('contact', contacts)
        @erased_users = Omni::ErasedSubject.among('user', users)
        @erased_invitations = erased_invitations(rows)
        @erased_conversations = erased_conversations(rows)
        @contact_names = contacts.any? && account ? contact_names(account, contacts) : {}
      end

      def metadata(row)
        return row.metadata.except(*NAMES) if erased?(row)

        name = @contact_names[row.target_id.to_i].presence if contact?(row)
        name ? { 'name' => name }.merge(row.metadata) : row.metadata
      end

      private

      def erased?(row)
        return @erased_contacts.include?(row.target_id.to_i) if contact?(row)

        case row.target_type
        when 'Conversation' then @erased_conversations.include?(row.target_id.to_i)
        when 'Omni::Invitation' then @erased_invitations.include?(row.target_id.to_i)
        else @erased_users.include?(user_of(row))
        end
      end

      def contact_names(account, ids)
        mask = Omni::PersonalDataMask.new(Omni::WorkspaceSetting.find_or_initialize_by(account_id: account.id))
        account.contacts.where(id: ids).pluck(:id, :name).to_h.transform_values { |name| mask.text(name) }
      end

      def contact?(row)
        row.target_type == 'Contact' && NOT_ONE_CONTACT.exclude?(row.action)
      end

      def user_of(row)
        row.target_type == 'User' ? row.target_id.to_i : row.metadata['user_id']&.to_i
      end

      # Older rows of a first e-mail or template to a customer hold the address or the number.
      def erased_conversations(rows)
        ids = rows.select { |row| row.target_type == 'Conversation' && row.metadata.values_at('to_email', 'phone_number').any? }
                  .map(&:target_id)
        return Set.new if ids.empty?

        ::Conversation.where(id: ids).where("additional_attributes ->> 'erased_at' IS NOT NULL").pluck(:id).to_set
      end

      def erased_invitations(rows)
        ids = rows.select { |row| row.target_type == 'Omni::Invitation' }.map(&:target_id)
        return Set.new if ids.empty?

        Omni::Invitation.where(id: ids).where('email LIKE ?', '%@erased.invalid').pluck(:id).to_set
      end
    end
  end
end
