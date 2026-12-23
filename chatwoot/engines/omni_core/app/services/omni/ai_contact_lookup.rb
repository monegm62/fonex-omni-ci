# frozen_string_literal: true

module Omni
  # The `lookup_contact` AI tool (Phase 7 S6). Matches by email, phone or exact
  # name inside the workspace. Only the conversation's own contact comes back
  # with details; any other match returns its id alone, so the AI Agent can
  # never read another customer's name, email or phone.
  class AiContactLookup
    MAX_MATCHES = 3
    MIN_PHONE_DIGITS = 6
    OPEN_TICKET_STATUSES = %w[open in_progress pending].freeze

    def initialize(account:, conversation:)
      @account = account
      @conversation = conversation
    end

    # nil when the arguments name nothing to look up.
    def call(email:, phone:, name:)
      relation = matching(email.to_s.strip, phone.to_s.gsub(/\D/, ''), name.to_s.strip)
      return nil unless relation

      rows = relation.order(:id).limit(MAX_MATCHES).to_a.map { |contact| row(contact) }
      { ok: true, count: rows.size, matches: rows }
    end

    private

    def matching(email, phone, name)
      contacts = ::Contact.where(account_id: @account.id)
      table = ::Contact.arel_table
      if email.present?
        contacts.where(table[:email].lower.eq(email.downcase))
      elsif phone.length >= MIN_PHONE_DIGITS
        contacts.where(phone_number: ["+#{phone}", phone])
      elsif name.present?
        contacts.where(table[:name].lower.eq(name.downcase))
      end
    end

    def row(contact)
      return { id: contact.id, is_conversation_contact: false } unless contact.id == @conversation.contact_id

      {
        id: contact.id, name: contact.name, is_conversation_contact: true, email: contact.email,
        phone_number: contact.phone_number,
        open_tickets: Omni::Ticket.for_account(@account.id).where(contact_id: contact.id, status: OPEN_TICKET_STATUSES).count
      }
    end
  end
end
