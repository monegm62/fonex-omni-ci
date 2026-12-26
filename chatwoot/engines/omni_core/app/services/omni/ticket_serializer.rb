# frozen_string_literal: true

module Omni
  # Canonical JSON serializer for Omni::Ticket lists and detail views.
  class TicketSerializer
    def initialize(ticket_service: nil)
      @ticket_service = ticket_service
    end

    def serialize(ticket, detail: false)
      payload = base_fields(ticket)
      return payload unless detail

      payload.merge(
        contact: serialize_contact(ticket.contact),
        conversation: serialize_conversation(ticket.conversation),
        can_edit: @ticket_service ? @ticket_service.can_edit?(ticket) : false,
        can_delete: @ticket_service ? @ticket_service.can_delete?(ticket) : false,
        can_delete_attachments: @ticket_service ? @ticket_service.can_delete_attachments?(ticket) : false
      )
    end

    def serialize_attachment(att)
      {
        id: att.id, filename: att.filename, content_type: att.content_type,
        byte_size: att.byte_size, download_url: att.download_url
      }
    end

    private

    def base_fields(ticket)
      core_fields(ticket).merge(association_fields(ticket))
    end

    def core_fields(ticket)
      {
        id: ticket.id, ticket_number: ticket.ticket_number, display_number: ticket.display_number,
        subject: ticket.subject, description_html: ticket.description_html,
        ticket_type: ticket.ticket_type, status: ticket.status, priority: ticket.priority,
        category: ticket.category, tags: ticket.tags,
        custom_attributes: ticket.custom_attributes || {},
        due_at: ticket.due_at&.iso8601, overdue: overdue?(ticket),
        attachments: ticket.ticket_attachments.map { |a| serialize_attachment(a) },
        created_at: ticket.created_at.iso8601, updated_at: ticket.updated_at.iso8601
      }
    end

    def association_fields(ticket)
      {
        inbox_id: ticket.inbox_id, inbox_name: ticket.inbox&.name,
        conversation_id: ticket.conversation_id,
        contact_id: ticket.contact_id, contact_name: ticket.contact&.name,
        assignee_id: ticket.assignee_id, assignee_name: ticket.assignee&.name,
        workgroup_id: ticket.workgroup_id, workgroup_name: ticket.workgroup&.name,
        created_by_user_id: ticket.created_by_user_id,
        created_by_name: ticket.created_by_user&.name,
        created_by_initials: initials_for(ticket.created_by_user&.name || ticket.contact&.name)
      }
    end

    def overdue?(ticket)
      ticket.due_at.present? && ticket.due_at < Time.current && !%w[resolved closed].include?(ticket.status)
    end

    def serialize_contact(contact)
      return nil unless contact

      { id: contact.id, name: contact.name, email: contact.email, phone_number: contact.phone_number }
    end

    def serialize_conversation(conv)
      return nil unless conv

      { id: conv.id, display_id: conv.display_id, status: conv.status, inbox_name: conv.inbox&.name }
    end

    def initials_for(name)
      parts = name.to_s.strip.split(/\s+/)
      return 'TK' if parts.empty?

      parts.first(2).map { |p| p[0].upcase }.join
    end
  end
end
