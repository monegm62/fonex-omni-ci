# frozen_string_literal: true

module Omni
  # Handles Unified Inbox messaging (Messages, Whisper, Notes) and WhatsApp Cloud
  # template sends with strict assignee ownership (🔴 1) and 24h window checks (🟠 4).
  class InboxMessageService
    class ForbiddenError < StandardError; end
    class ValidationError < StandardError; end
    class WindowExpiredError < StandardError; end

    TYPING_EVENT = 'omni.conversation.typing'

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def create_message!(conversation, params:)
      mode = (params[:mode].presence || 'message').to_s
      raise ValidationError, 'mode must be message, whisper, or note' unless %w[message whisper note].include?(mode)

      authorize_message!(conversation, mode)
      enforce_reply_window!(conversation) if mode == 'message'

      builder_params = build_message_params(params, mode)
      msg = ::Messages::MessageBuilder.new(author, conversation, builder_params).perform
      clear_pending_handover!(conversation) if mode == 'message'
      msg
    end

    # A product or catalogue message: same owner and 24-hour rules as a typed reply.
    def create_catalogue_message!(conversation, content:, content_attributes:)
      authorize_message!(conversation, 'message')
      enforce_reply_window!(conversation)
      params = build_message_params({ content: content }, 'message').merge(content_attributes: content_attributes)
      message = ::Messages::MessageBuilder.new(author, conversation, params).perform
      clear_pending_handover!(conversation)
      message
    end

    # The people who may open the conversation see that this person is writing (nothing is stored,
    # and the customer is not told). Only a person who may write in that mode can signal it.
    def signal_typing!(conversation, params:)
      authorize_message!(conversation, (params[:mode].presence || 'message').to_s)
      tokens = Omni::ConversationAudience.new(conversation).tokens(except: @user)
      return if tokens.empty?

      ::ActionCableBroadcastJob.perform_later(tokens, TYPING_EVENT, {
                                                account_id: @account.id, id: conversation.id,
                                                conversation_id: conversation.display_id,
                                                user: { id: @user.id, name: @user.name },
                                                typing: ActiveModel::Type::Boolean.new.cast(params[:typing]) == true
                                              })
    end

    def send_template!(conversation, params:)
      authorize_message!(conversation, 'message')
      channel = conversation.inbox.channel
      raise ValidationError, 'Templates can only be sent on WhatsApp Cloud channels' unless channel.is_a?(::Channel::Whatsapp)

      tpl = find_approved_template!(channel, params[:template_name], params[:language])
      Omni::MarketingOptOutGuard.ensure_sendable!(
        account: @account, channel: channel, recipient: conversation.contact_inbox&.source_id,
        contact: conversation.contact, template_name: tpl['name'], language: tpl['language'],
        consent: { source: params[:consent_source], user: @user }
      )
      body_params = Array(params[:body_params]).map(&:to_s)
      rendered = render_template_body(tpl, body_params)
      tpl_attrs = build_template_additional_attrs(tpl, body_params, params)

      msg = conversation.messages.create!(
        account: @account, inbox: conversation.inbox, sender: author,
        message_type: :template, content: rendered, additional_attributes: tpl_attrs
      )
      clear_pending_handover!(conversation)
      msg
    end

    def list_templates(channel_config)
      channel = channel_config.inbox.channel
      return [] unless channel.is_a?(::Channel::Whatsapp)

      Array(channel.message_templates)
        .select { |t| t['status'].to_s.casecmp?('approved') }
        .map { |tpl| Omni::WhatsappTemplateSerializer.call(tpl) }
    end

    private

    # Single-pass substitution so a value containing {{2}} is never re-expanded (🟡 12, Phase 3 carry-over).
    def render_template_body(tpl, body_params)
      template_body_text(tpl).gsub(/\{\{(\d+)\}\}/) do |match|
        idx = Regexp.last_match(1).to_i - 1
        idx >= 0 && idx < body_params.length ? body_params[idx] : match
      end
    end

    # Clears handover_deadline_at immediately when the assigned agent sends a public reply
    # so Realtime Monitor transitions the conversation from Pending to Active right away (🟠 2).
    def clear_pending_handover!(conversation)
      updated = Omni::QueueEntry.for_account(@account.id)
                                .where(conversation_id: conversation.id, status: 'assigned', assigned_user_id: @user.id)
                                .where.not(handover_deadline_at: nil)
                                .update_all(handover_deadline_at: nil, updated_at: Time.current)
      Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'agent.replied') if updated.positive?
    end

    # A key of the public API: its permissions were checked at the door, and it is never an assignee.
    def api?
      @user.is_a?(Omni::ApiActor)
    end

    def author
      api? ? @user.agent_bot : @user
    end

    def authorize_message!(conversation, mode)
      return if api?

      if @role == 'collaborator'
        return if mode == 'note'

        raise ForbiddenError, 'Collaborators can only add private Notes inside assigned workgroups'
      end
      return if conversation.assignee_id == @user.id
      return if %w[whisper note].include?(mode) && Omni::Rbac.at_least?(@role, 'supervisor')

      raise ForbiddenError, 'Only the assigned agent can send public replies; join the conversation first'
    end

    def enforce_reply_window!(conversation)
      return if conversation.can_reply?(automated: api?)

      raise WindowExpiredError, 'Outside 24-hour customer service window; send an approved template instead'
    end

    def build_message_params(params, mode)
      is_private = %w[whisper note].include?(mode)
      out = {
        content: params[:content].to_s,
        message_type: 'outgoing',
        private: is_private,
        attachments: params[:attachments],
        content_attributes: is_private ? { 'omni_kind' => mode } : {},
        # Meta's HUMAN_AGENT tag is allowed only for a reply a person typed here.
        typed_in_inbox: !is_private && !api?
      }
      if !is_private && params[:subject].present?
        out[:subject] = params[:subject]
        out[:cc_emails] = params[:cc_emails]
        out[:bcc_emails] = params[:bcc_emails]
      end
      out
    end

    def find_approved_template!(channel, name, language)
      tpl = Array(channel.message_templates).find do |item|
        item['name'].to_s == name.to_s &&
          (language.blank? || item['language'].to_s == language.to_s) &&
          item['status'].to_s.casecmp?('approved')
      end
      raise ValidationError, "Approved template '#{name}' not found on this WhatsApp channel" unless tpl

      tpl
    end

    def template_body_text(tpl)
      Omni::WhatsappTemplateSerializer.body_text_for(tpl)
    end

    def build_template_additional_attrs(tpl, body_params, params)
      indexed = body_params.each_with_index.to_h { |val, idx| [(idx + 1).to_s, val] }
      {
        'template_params' => {
          'name' => tpl['name'].to_s, 'category' => tpl['category'].to_s, 'language' => tpl['language'].to_s,
          'processed_params' => {
            'body' => indexed,
            'header' => Array(params[:header_params]).map(&:to_s),
            'buttons' => Array(params[:button_params]).map(&:to_s)
          }
        }
      }
    end
  end
end
