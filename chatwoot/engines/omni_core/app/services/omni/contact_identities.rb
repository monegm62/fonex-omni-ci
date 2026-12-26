# frozen_string_literal: true

module Omni
  # The numbers and e-mail addresses that are proof a contact is reached there: the contact's own
  # fields and the sender address of its WhatsApp and e-mail conversations. What a web visitor only
  # typed (unverified_*) and the name are never proof.
  class ContactIdentities
    def initialize(account:)
      @account = account
      @country = (Omni::WorkspaceSetting.find_by(account_id: account.id) ||
                  Omni::WorkspaceSetting.new(account_id: account.id)).resolved_campaign_settings[:default_country]
    end

    def phones(contact)
      ([contact.phone_number] + whatsapp_sources(contact)).filter_map { |raw| normalize(raw) }.uniq
    end

    def emails(contact)
      ([contact.email] + sources(contact, 'Channel::Email')).filter_map { |raw| raw.to_s.strip.downcase.presence }.uniq
    end

    def normalize(raw)
      value = raw.to_s.delete_prefix('whatsapp:')
      return if value.blank? || value.match?(RegexHelper::WHATSAPP_BSUID_REGEX)

      # A WhatsApp sender is the full international number without its plus.
      value = "+#{value}" if raw.to_s.match?(/\A\d{11,15}\z/) && !value.start_with?('0')
      Omni::CampaignPhoneNormalizer.normalize(value, default_country: @country)
    end

    def whatsapp_sources(contact)
      sources(contact, 'Channel::Whatsapp') +
        sources(contact, 'Channel::TwilioSms').select { |source| source.start_with?('whatsapp:') }
    end

    # Every address a marketing stop must cover: [phone hashes, WhatsApp user id hashes].
    def marketing_hashes(contacts)
      raw = contacts.flat_map do |contact|
        [contact.phone_number, *Array(contact.additional_attributes['other_phone_numbers']), *whatsapp_sources(contact)]
      end
      bsuids, phones = raw.compact_blank.map { |value| value.delete_prefix('whatsapp:') }
                          .partition { |value| value.match?(RegexHelper::WHATSAPP_BSUID_REGEX) }
      phones += phones.filter_map { |value| normalize(value) }
      [phones.filter_map { |value| Omni::PhoneHmac.for_phone(value) }.uniq,
       bsuids.filter_map { |value| Omni::PhoneHmac.for_bsuid(value) }.uniq]
    end

    def holders_of_phone(e164)
      digits = e164.delete('+')
      # The last nine digits find numbers stored in a local form; normalising then decides.
      by_field = @account.contacts.where('phone_number LIKE ?', "%#{digits.last(9)}")
                         .pluck(:id, :phone_number).filter_map { |id, raw| id if normalize(raw) == e164 }
      by_field | link_holders(%w[Channel::Whatsapp Channel::TwilioSms], [digits, e164, "whatsapp:#{e164}"]) |
        merge_holders('phone_number', [e164, digits])
    end

    def holders_of_email(email)
      by_field = @account.contacts.where('LOWER(email) = ?', email).pluck(:id)
      by_field | link_holders(%w[Channel::Email], [email]) | merge_holders('email', [email])
    end

    private

    # The second numbers and addresses of a contact (other_phone_numbers, other_emails) come from merges only,
    # and that table is small; the contacts have no index on them.
    def merge_holders(key, values)
      Omni::ContactMerge.for_account(@account.id).where("LOWER(snapshot -> 'contact' ->> ?) IN (?)", key, values)
                        .distinct.pluck(:surviving_contact_id)
    end

    def sources(contact, channel_type)
      contact.contact_inboxes.joins(:inbox).where(inboxes: { channel_type: channel_type }).pluck(:source_id)
    end

    def link_holders(channel_types, source_ids)
      ::ContactInbox.joins(:inbox)
                    .where(source_id: source_ids, inboxes: { account_id: @account.id, channel_type: channel_types })
                    .distinct.pluck(:contact_id)
    end
  end
end
