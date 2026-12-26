# frozen_string_literal: true

module Omni
  # Handles outbound Email and outbound WhatsApp Cloud Template initiation (🟡 9):
  # validates recipients, reuses existing contacts by email/phone, and writes AuditLog.
  class OutboundConversationService
    E164_REGEX = /\A\+[1-9]\d{1,14}\z/

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def start_email!(params:)
      email = params[:to_email].to_s.strip.downcase
      unless URI::MailTo::EMAIL_REGEXP.match?(email)
        raise Omni::InboxMessageService::ValidationError, 'A valid recipient email address is required'
      end

      cfg = find_accessible_channel!(params[:channel_id], 'email')
      contact = find_or_create_contact_by_email!(email, params[:contact_name])
      conv = find_or_create_conversation!(cfg.inbox, contact, source_id: email)
      msg = message_service.create_message!(conv, params: params.merge(content: params[:body], mode: 'message'))
      record_audit!('inbox.outbound_email_started', conv, { channel_id: cfg.id })
      [conv.reload, msg]
    end

    def start_whatsapp_template!(params:)
      phone = params[:phone_number].to_s.strip
      raise Omni::InboxMessageService::ValidationError, 'A valid E.164 phone number (+...) is required' unless E164_REGEX.match?(phone)

      cfg = find_accessible_channel!(params[:channel_id], 'whatsapp_cloud')
      Omni::MarketingOptOutGuard.ensure_sendable!(
        account: @account, channel: cfg.inbox.channel, recipient: phone,
        template_name: params[:template_name], language: params[:language],
        consent: { source: params[:consent_source], user: @user }
      )
      contact = find_or_create_contact_by_phone!(phone, params[:contact_name])
      conv = find_or_create_conversation!(cfg.inbox, contact, source_id: phone.delete('+'))
      msg = message_service.send_template!(conv, params: params)
      record_audit!('inbox.outbound_template_started', conv,
                    { phone_last4: Omni::PhoneHmac.last4(phone), template_name: params[:template_name], channel_id: cfg.id })
      [conv.reload, msg]
    end

    private

    def message_service
      @message_service ||= Omni::InboxMessageService.new(
        account: @account, user: @user, role: @role, request: @request
      )
    end

    def find_accessible_channel!(channel_id, expected_kind)
      unless Omni::Rbac.can?(@role, :inbox_reply)
        raise Omni::InboxMessageService::ForbiddenError, 'Collaborators cannot start outbound conversations'
      end

      cfg = Omni::ChannelConfig.find_by(account_id: @account.id, id: channel_id.to_i, channel_kind: expected_kind)
      raise Omni::InboxMessageService::ValidationError, "Channel of type #{expected_kind} not found" unless cfg

      unless Omni::Rbac.at_least?(@role, 'admin') || ::InboxMember.exists?(inbox_id: cfg.inbox_id, user_id: @user.id)
        raise Omni::InboxMessageService::ForbiddenError, 'You do not have access to this channel'
      end

      cfg
    end

    def find_or_create_contact_by_email!(email, name)
      existing = ::Contact.where(account_id: @account.id)
                          .where(::Contact.arel_table[:email].lower.eq(email)).first
      return existing if existing

      ::Contact.create!(account: @account, email: email, name: name.presence || email.split('@').first)
    end

    def find_or_create_contact_by_phone!(phone, name)
      existing = ::Contact.find_by(account_id: @account.id, phone_number: phone)
      return existing if existing

      ::Contact.create!(account: @account, phone_number: phone, name: name.presence || phone)
    end

    def find_or_create_conversation!(inbox, contact, source_id:)
      ci = ::ContactInbox.find_or_create_by!(contact: contact, inbox: inbox) { |rec| rec.source_id = source_id }
      existing = ::Conversation.where(account: @account, inbox: inbox, contact_inbox: ci, status: :open,
                                      assignee_id: [@user.id, nil]).order(created_at: :desc).first
      return existing.assignee_id ? existing : take!(existing) if existing

      ::Conversation.create!(account: @account, inbox: inbox, contact: contact, contact_inbox: ci, assignee: @user)
    end

    # Joining also takes the conversation out of the queue, so no other agent gets it.
    def take!(conversation)
      unless Omni::InboxQueryService.new(account: @account, user: @user, role: @role).accessible_relation.exists?(conversation.id)
        raise Omni::InboxMessageService::ForbiddenError, 'You do not have access to this conversation'
      end

      Omni::InboxActionService.new(account: @account, user: @user, role: @role, request: @request).join!(conversation).first
    rescue Omni::InboxActionService::ForbiddenError => e
      raise Omni::InboxMessageService::ForbiddenError, e.message
    end

    def record_audit!(action, conversation, metadata)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Conversation', target_id: conversation.id, metadata: metadata, request: @request
      )
    end
  end
end
