# frozen_string_literal: true

module Omni
  # Who the customer of a conversation is, for the tools of an AI Agent. Only what the channel itself
  # shows counts; a phone or an e-mail that somebody typed is left out.
  class AiCustomerIdentity
    def initialize(conversation)
      @conversation = conversation
      @source_id = conversation.contact_inbox&.source_id.to_s
    end

    # phone_proof 'sender': this number writes. email_proof 'reply_address': the answer goes to this
    # address and to nobody else, but a sender can be forged and the product cannot tell: omni-ai
    # never lets a tool that changes something use it without an approval.
    def to_h
      {
        contact_id: @conversation.contact_id, identifier: identifier,
        phone: phone, phone_proof: phone && 'sender',
        email: email, email_proof: email && 'reply_address'
      }
    end

    private

    # Meta's own webhooks are signed; another provider's word for the number is not checked.
    def phone
      return unless @conversation.inbox.channel.try(:provider) == 'whatsapp_cloud'

      "+#{@source_id}" if @source_id.match?(/\A\d{8,15}\z/)
    end

    def email
      @conversation.contact&.email.presence if @conversation.inbox.email?
    end

    # The id the shop's own site signed for its web chat (Omni::WidgetSessionService).
    def identifier
      @source_id.delete_prefix('id:') if @conversation.inbox.web_widget? && @source_id.start_with?('id:')
    end
  end
end
