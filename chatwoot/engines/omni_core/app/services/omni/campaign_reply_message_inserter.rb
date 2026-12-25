# frozen_string_literal: true

module Omni
  # Inserts a sent campaign template message into the conversation on first reply
  # attribution via ::Message.insert (no callbacks, no Meta resend, no flows/AI/
  # notifications/reopen/reassign) and broadcasts only to Inbox members over ActionCable.
  class CampaignReplyMessageInserter
    MAX_CONTENT_LENGTH = 150_000

    def initialize(message:, recipient:)
      @message = message
      @recipient = recipient
    end

    # Inserts inside the caller's transaction; caller runs broadcast! after commit.
    def insert!
      existing = find_existing_message
      return existing if existing

      campaign = @recipient.campaign
      content = render_content(campaign).truncate(MAX_CONTENT_LENGTH)
      inserted_id = insert_raw_message!(campaign, content)
      return nil unless inserted_id

      link_inbound_reply!(inserted_id)
      ::Message.unscoped.find_by(id: inserted_id)
    end

    def broadcast!(inserted)
      return unless inserted

      conv = @message.conversation
      tokens = Omni::CollaboratorCable.within_workgroups(
        conv, Omni::CollaboratorCable.without_collaborators(conv.account_id, inbox_member_tokens(conv))
      )
      Omni::CollaboratorCable.notify!(conv)
      return if tokens.blank?

      payload = inserted.push_event_data.merge(account_id: conv.account_id)
      ::ActionCableBroadcastJob.perform_later(tokens, 'message.created', payload)
    rescue StandardError => e
      Rails.logger.warn("[Omni::CampaignReplyMessageInserter] broadcast failed message_id=#{inserted.id} error=#{e.class}")
    end

    private

    def find_existing_message
      return nil if @recipient.wamid.blank?

      ::Message.unscoped.find_by(account_id: @message.account_id, inbox_id: @message.inbox_id, source_id: @recipient.wamid)
    end

    def insert_raw_message!(campaign, content)
      sent_at = @recipient.sent_at || @message.created_at
      result = ::Message.insert(
        {
          account_id: @message.account_id,
          inbox_id: @message.inbox_id,
          conversation_id: @message.conversation_id,
          message_type: ::Message.message_types[:template],
          content_type: ::Message.content_types[:text],
          # The recipient's own status, so a webhook repeating it changes nothing and notifies no integration.
          status: ::Message.statuses.fetch(@recipient.status, ::Message.statuses[:sent]),
          private: false,
          content: content,
          processed_message_content: content,
          source_id: @recipient.wamid.presence,
          content_attributes: { 'campaign_id' => campaign.id },
          additional_attributes: {},
          external_source_ids: {},
          created_at: sent_at,
          updated_at: sent_at
        },
        returning: %i[id]
      )
      result.first&.fetch('id', nil)
    end

    def link_inbound_reply!(inserted_id)
      return if @recipient.wamid.blank? || @message.id.blank?

      attrs = @message.content_attributes.to_h
      return if attrs['in_reply_to'].present?
      return unless attrs['in_reply_to_external_id'].to_s == @recipient.wamid

      @message.update_columns(
        content_attributes: attrs.merge('in_reply_to' => inserted_id, 'in_reply_to_external_id' => @recipient.wamid)
      )
    end

    def inbox_member_tokens(conversation)
      agent_tokens = conversation.inbox.members.pluck(:pubsub_token)
      admin_tokens = conversation.account.administrators.pluck(:pubsub_token)
      (agent_tokens + admin_tokens).compact.uniq
    end

    def render_content(campaign)
      snapshot = campaign.template_snapshot || {}
      tpl_meta = Omni::WhatsappTemplateSerializer.call(snapshot)
      header = render_header(snapshot, campaign.static_params || {})
      body = render_body(tpl_meta, campaign)
      [header, body].compact_blank.join("\n\n").presence || campaign.template_name.to_s
    end

    def render_header(snapshot, static_params)
      header_comp = Array(snapshot['components']).find { |c| c['type'].to_s.casecmp?('header') }
      return nil unless header_comp && header_comp['format'].to_s.casecmp?('TEXT')

      text = header_comp['text'].to_s
      value = static_params['header_text'].to_s
      return text if value.empty?

      text.gsub(/\{\{[^}]+\}\}/) { value }
    end

    def render_body(tpl_meta, campaign)
      body = tpl_meta[:body_text].to_s
      values = safe_decrypt_variables(campaign)
      return body if values.empty?

      vars = Array(tpl_meta[:body_variables])
      if campaign.parameter_format == 'named'
        substitute_named(body, vars, values)
      else
        substitute_positional(body, vars, values)
      end
    end

    def substitute_named(text, var_names, values)
      rendered = text.dup
      var_names.each_with_index do |var_name, idx|
        next if values[idx].nil?

        rendered = rendered.gsub(/\{\{\s*#{Regexp.escape(var_name.to_s)}\s*\}\}/) { values[idx] }
      end
      rendered
    end

    def substitute_positional(text, var_names, values)
      rendered = text.dup
      values.each_with_index do |val, idx|
        token = var_names[idx].presence || (idx + 1).to_s
        rendered = rendered.gsub(/\{\{\s*#{Regexp.escape(token.to_s)}\s*\}\}/) { val }
      end
      rendered
    end

    def safe_decrypt_variables(_campaign)
      return [] if @recipient.encrypted_variables.blank?

      Array(@recipient.variables).map(&:to_s)
    rescue StandardError => e
      Rails.logger.warn("[Omni::CampaignReplyMessageInserter] variables unavailable recipient_id=#{@recipient.id} error=#{e.class}")
      []
    end
  end
end
