# frozen_string_literal: true

module Omni
  module Privacy
    # Everything that names a contact, read before the contact is emptied: its own fields, those of the
    # contacts merged into it, and its addresses on the channels.
    class ContactIdentity
      E164 = /\A\+[1-9]\d{6,14}\z/

      def initialize(contact)
        @contact = contact
        @account = contact.account
        @identities = Omni::ContactIdentities.new(account: @account)
        merges = Omni::ContactMerge.where(surviving_contact_id: contact.id).pluck(:removed_contact_id, :snapshot)
        @merged_ids = merges.map(&:first)
        @merged = merges.map(&:last).flat_map { |snapshot| snapshot.values_at('contact', 'survivor_before').compact }
      end

      # `phones`, `emails` and the hashes find rows that name no contact. An address that another contact of the
      # company also holds is left out: such a row cannot be told apart, and the other contact stays as it is.
      def to_h
        sources = whatsapp_ids
        phones, shared_phones = proven_phones.partition { |phone| others(@identities.holders_of_phone(phone)).empty? }
        emails, shared_emails = proven_emails.partition { |email| others(@identities.holders_of_email(email)).empty? }
        {
          'merged_ids' => @merged_ids, 'names' => names, 'phones' => phones, 'emails' => emails,
          'phone_hashes' => phones.filter_map { |phone| Omni::PhoneHmac.for_phone(phone) },
          'bsuid_hashes' => sources.filter_map { |id| Omni::PhoneHmac.for_bsuid(id) },
          'email_hashes' => emails.filter_map { |email| Omni::PhoneHmac.for_bsuid("email:#{email}") },
          'shared' => (shared_phones + shared_emails).any?
        }
      end

      # The other contacts of the company with a number or address of this one.
      def others_with_same_address
        found = proven_phones.flat_map { |phone| @identities.holders_of_phone(phone) } +
                proven_emails.flat_map { |email| @identities.holders_of_email(email) }
        others(found.uniq)
      end

      private

      def others(ids) = ids - [@contact.id]

      # The contact and what was merged into it, as plain attributes.
      def records
        [@contact.attributes, *@merged]
      end

      def extra(key)
        records.flat_map { |record| Array((record['additional_attributes'] || {})[key]) }
      end

      def names
        full = records.flat_map { |record| [record['name'], record.values_at('name', 'middle_name', 'last_name').compact_blank.join(' ')] }
        comments = Omni::SocialComment.where(conversation_id: @account.conversations.where(contact_id: @contact.id).select(:id))
                                      .distinct.limit(20).pluck(:commenter_name)
        (full + comments).filter_map { |name| name.to_s.squish.presence }.uniq
      end

      # Only what is proof (Omni::ContactIdentities): a number a web visitor typed may be somebody else's.
      def proven_phones
        @proven_phones ||= (records.pluck('phone_number') + extra('other_phone_numbers') + @identities.whatsapp_sources(@contact))
                           .filter_map { |raw| e164(raw) }.uniq
      end

      # Also a number that no country's plan knows: it was stored, so it is looked for.
      def e164(raw)
        return if raw.blank?

        plain = "+#{raw.delete_prefix('whatsapp:').delete_prefix('+')}"
        @identities.normalize(raw) || (plain if E164.match?(plain))
      end

      def proven_emails
        @proven_emails ||= (@identities.emails(@contact) + (records.pluck('email') + extra('other_emails'))
                                                            .filter_map { |raw| raw.to_s.strip.downcase.presence }).uniq
      end

      def whatsapp_ids
        ids = @identities.whatsapp_sources(@contact).map { |id| id.delete_prefix('whatsapp:') }
                         .grep(RegexHelper::WHATSAPP_BSUID_REGEX)
        ids.reject do |id|
          ::ContactInbox.joins(:inbox).where(inboxes: { account_id: @account.id }, source_id: id).where.not(contact_id: @contact.id).exists?
        end
      end
    end
  end
end
