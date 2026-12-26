# frozen_string_literal: true

module Omni
  # Creates, updates, and deletes canonical Omni::Ticket records with account-scoped link checks (🔴 2),
  # ActiveStorage blob attachments (🟠 3, 🟡 6), row-locked ticket_number allocation (🟠 6),
  # sanitized description_html (🟡 7, 🟡 6), custom fields validation (🟡 5), and audit logging (🟡 8).
  class TicketService
    class ForbiddenError < StandardError; end
    class ValidationError < StandardError; end

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def create!(params)
      if params[:assignee_id].present? && !Omni::Rbac.can?(@role, :tickets_assign)
        raise ForbiddenError, 'Collaborators cannot assign tickets'
      end

      conversation = resolve_conversation!(params[:conversation_id])
      enforce_conversation_ownership!(conversation) if conversation

      ActiveRecord::Base.transaction do
        ticket = build_ticket(params, conversation)
        ticket.save!
        attachment_service.attach_files!(ticket, params[:attachments])
        attachment_service.attach_pending_blobs!(ticket, params[:pending_blob_signed_ids])
        log_ticket_creation!(ticket, conversation)
        ticket.reload
      end
    rescue Omni::CustomFieldValueValidator::ValidationError => e
      raise ValidationError, e.message
    end

    def update!(ticket, params)
      raise ForbiddenError, 'You do not have permission to edit this ticket' unless can_edit?(ticket)
      if params.key?(:assignee_id) && params[:assignee_id].to_s != ticket.assignee_id.to_s &&
         !Omni::Rbac.can?(@role, :tickets_assign)
        raise ForbiddenError, 'Collaborators cannot assign tickets'
      end

      ActiveRecord::Base.transaction do
        apply_update_attributes!(ticket, params)
        ticket.save!
        attachment_service.attach_files!(ticket, params[:attachments]) if params[:attachments].present?
        attachment_service.attach_pending_blobs!(ticket, params[:pending_blob_signed_ids]) if params[:pending_blob_signed_ids].present?
        record_audit!('ticket.updated', ticket, { status: ticket.status, priority: ticket.priority, assignee_id: ticket.assignee_id })
        ticket.reload
      end
    rescue Omni::CustomFieldValueValidator::ValidationError => e
      raise ValidationError, e.message
    end

    # Deletes a ticket (supervisor+ only) + writes ticket.deleted audit in one transaction;
    # ActiveStorage `dependent: :purge_later` queues blob purges only after commit (🟡 8, review 🟡 3).
    def destroy!(ticket)
      raise ForbiddenError, 'Only supervisors or admins can delete tickets' unless can_delete?(ticket)

      meta = { ticket_number: ticket.ticket_number, subject: ticket.subject, attachments_count: ticket.ticket_attachments.count }
      ticket_id = ticket.id
      ActiveRecord::Base.transaction do
        ticket.destroy!
        Omni::AuditLog.record!(
          action: 'ticket.deleted', actor_user_id: @user.id, account_id: @account.id,
          target_type: 'Omni::Ticket', target_id: ticket_id, metadata: meta, request: @request
        )
      end
    end

    # Whoever sees a ticket may edit it: every role may work on tickets. Deleting is narrower.
    def can_edit?(ticket)
      Omni::Rbac.at_least?(@role, 'admin') ||
        Omni::TicketQueryService.new(account: @account, user: @user, role: @role).visible_relation.exists?(id: ticket.id)
    end

    # Files are gone for good, so an agent removes them only from a ticket of their own.
    def can_delete_attachments?(ticket)
      return can_edit?(ticket) if @role == 'collaborator'
      return can_delete?(ticket) if Omni::Rbac.at_least?(@role, 'supervisor')

      ticket.assignee_id == @user.id || ticket.created_by_user_id == @user.id ||
        (ticket.conversation_id.present? && ticket.conversation&.assignee_id == @user.id)
    end

    def delete_attachment!(ticket, attachment_id)
      raise ForbiddenError, 'You do not have permission to edit this ticket' unless can_delete_attachments?(ticket)

      ActiveRecord::Base.transaction do
        file_name = attachment_service.remove_attachment!(ticket, attachment_id)
        record_audit!('ticket.attachment_deleted', ticket, { ticket_number: ticket.ticket_number, file_name: file_name })
      end
    end

    def can_delete?(ticket)
      return true if Omni::Rbac.at_least?(@role, 'admin')

      Omni::Rbac.at_least?(@role, 'supervisor') && supervisor_in_scope?(ticket)
    end

    private

    def attachment_service
      @attachment_service ||= Omni::TicketAttachmentService.new(account: @account, user: @user)
    end

    def link_resolver
      @link_resolver ||= Omni::TicketLinkResolver.new(
        account: @account,
        contacts: Omni::ContactScope.new(account: @account, user: @user, role: @role).apply(@account.contacts)
      )
    end

    def supervisor_in_scope?(ticket)
      scope = Omni::WorkgroupVisibilityScope.new(account: @account, user: @user, role: @role)
      return true unless scope.restricted?

      scope.visible_workgroup_ids.include?(ticket.workgroup_id) ||
        ticket.assignee_id == @user.id || ticket.created_by_user_id == @user.id
    end

    def resolve_conversation!(conversation_id)
      return nil if conversation_id.blank?

      ::Conversation.where(account_id: @account.id).find(conversation_id.to_i)
    end

    def enforce_conversation_ownership!(conversation)
      return if @user.is_a?(Omni::ApiActor) # its permission for tickets was checked at the door

      if @role == 'collaborator'
        allowed = Omni::InboxQueryService.new(account: @account, user: @user, role: @role)
                                         .accessible_relation.exists?(id: conversation.id)
        return if allowed

        raise ForbiddenError, 'Conversation is outside your assigned workgroups'
      end
      return if conversation.assignee_id == @user.id

      raise ForbiddenError, 'Only the assigned agent can create a ticket from this conversation'
    end

    def build_ticket(params, conversation)
      Omni::Ticket.new(
        account: @account, subject: params[:subject],
        description_html: params[:description_html] || params[:description],
        ticket_type: params[:ticket_type].presence || 'inquiry',
        priority: params[:priority].presence || 'medium',
        status: params[:status].presence || 'open',
        created_by_user_id: @user.id, due_at: parse_due_at(params[:due_at]),
        custom_attributes: validated_custom_attributes(existing: {}, params: params, mode: :create),
        **link_resolver.resolve_links!(params, conversation)
      )
    end

    def apply_update_attributes!(ticket, params)
      %i[subject ticket_type priority status].each { |k| ticket.public_send(:"#{k}=", params[k]) if params.key?(k) }
      ticket.description_html = params[:description_html] if params.key?(:description_html)
      ticket.description_html = params[:description] if !params.key?(:description_html) && params.key?(:description)
      ticket.due_at = parse_due_at(params[:due_at]) if params.key?(:due_at)
      link_resolver.apply_updates!(ticket, params)
      return unless params.key?(:custom_attributes) || params.key?(:category) || params.key?(:tags)

      ticket.custom_attributes = validated_custom_attributes(existing: ticket.custom_attributes || {}, params: params, mode: :update)
    end

    def validated_custom_attributes(existing:, params:, mode:)
      incoming = params[:custom_attributes].is_a?(Hash) ? params[:custom_attributes].deep_stringify_keys : {}
      merged = Omni::CustomFieldValueValidator.new(account: @account, entity_type: 'ticket')
                                              .validate_and_merge!(existing: existing, incoming: incoming, mode: mode)
      merged['category'] = params[:category].to_s.strip if params[:category].present?
      merged['tags'] = Array(params[:tags]).map { |t| t.to_s.strip }.reject(&:blank?) if params.key?(:tags)
      merged
    end

    def parse_due_at(raw)
      raw.present? ? Time.zone.parse(raw.to_s) : nil
    end

    def log_ticket_creation!(ticket, conversation)
      if conversation
        Omni::ConversationEvent.record!(
          account: @account, conversation: conversation, actor: @user, event_type: 'ticket_created',
          summary: "#{@user.name} created ticket #{ticket.display_number}",
          metadata: { ticket_id: ticket.id, ticket_number: ticket.ticket_number }
        )
      end
      record_audit!('ticket.created', ticket, { ticket_number: ticket.ticket_number, conversation_id: conversation&.id })
    end

    def record_audit!(action, ticket, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Omni::Ticket', target_id: ticket.id, metadata: metadata, request: @request
      )
    end
  end
end
