# frozen_string_literal: true

require 'csv'

module Omni
  # Exports conversation transcripts in TXT, JSON, or CSV with formula-injection neutralization (🟡 8)
  # and strict exclusion of private whispers/notes unless supervisor+ explicitly requests include_internal.
  class InboxExportService
    class ForbiddenError < StandardError; end

    FORMULA_PREFIX_REGEX = /\A\s*[=+\-@\t\r]/
    E164_PHONE_REGEX = /\A\+\d{6,15}\z/
    # Excel reads a CSV as UTF-8 (Arabic names and messages) only when it starts with a BOM.
    CSV_UTF8_BOM = "\uFEFF"

    def initialize(account:, user:, role:, request: nil)
      @account = account
      @user = user
      @role = role.to_s
      @request = request
    end

    def export(conversation, format: 'txt', include_internal: false)
      raise ForbiddenError, 'Collaborators cannot export conversations' unless Omni::Rbac.can?(@role, :inbox_export)
      if include_internal && !Omni::Rbac.at_least?(@role, 'supervisor')
        raise ForbiddenError, 'Only supervisors can export private whispers and notes'
      end

      messages = fetch_messages(conversation, include_internal)
      record_export_audit!(conversation, format, include_internal)

      case format.to_s.downcase
      when 'json' then build_json(conversation, messages)
      when 'csv' then build_csv(conversation, messages)
      else build_txt(conversation, messages)
      end
    end

    def self.neutralize_csv_cell(value)
      str = value.to_s
      return str if E164_PHONE_REGEX.match?(str)

      FORMULA_PREFIX_REGEX.match?(str) ? "'#{str}" : str
    end

    private

    def fetch_messages(conversation, include_internal)
      scope = conversation.messages.includes(:sender).order(:created_at, :id)
      include_internal ? scope : scope.where(private: false)
    end

    def build_txt(conversation, messages)
      lines = ["Conversation ##{conversation.display_id} — #{conversation.contact&.name}"]
      messages.each do |msg|
        tag = msg.private? ? "[INTERNAL:#{(msg.content_attributes || {})['omni_kind'] || 'whisper'}]" : "[#{msg.message_type.upcase}]"
        sender = msg.sender&.try(:name) || 'System'
        lines << "#{msg.created_at.iso8601} #{tag} #{sender}: #{Omni::MentionNotice.plain(msg.content)}"
      end
      { content: "#{lines.join("\n")}\n", content_type: 'text/plain; charset=utf-8',
        filename: "conversation-#{conversation.display_id}.txt" }
    end

    def build_json(conversation, messages)
      payload = {
        conversation_id: conversation.id,
        display_id: conversation.display_id,
        contact_name: conversation.contact&.name,
        exported_at: Time.current.iso8601,
        messages: messages.map do |msg|
          {
            id: msg.id, message_type: msg.message_type, private: msg.private?,
            mode: msg.private? ? ((msg.content_attributes || {})['omni_kind'] || 'whisper') : 'message',
            sender: msg.sender&.try(:name) || 'System',
            content: msg.content.to_s, created_at: msg.created_at.iso8601
          }
        end
      }
      { content: JSON.pretty_generate(payload), content_type: 'application/json; charset=utf-8',
        filename: "conversation-#{conversation.display_id}.json" }
    end

    def build_csv(conversation, messages)
      csv_data = CSV_UTF8_BOM + CSV.generate(headers: true) do |csv|
        csv << %w[timestamp message_type private sender content]
        messages.each do |msg|
          csv << [
            msg.created_at.iso8601,
            self.class.neutralize_csv_cell(msg.message_type),
            msg.private?,
            self.class.neutralize_csv_cell(msg.sender&.try(:name) || 'System'),
            self.class.neutralize_csv_cell(msg.content)
          ]
        end
      end
      { content: csv_data, content_type: 'text/csv; charset=utf-8',
        filename: "conversation-#{conversation.display_id}.csv" }
    end

    def record_export_audit!(conversation, format, include_internal)
      Omni::ConversationEvent.record!(
        account: @account, conversation: conversation, actor: @user,
        event_type: 'chat_exported', summary: "#{@user.name} exported chat (#{format})",
        metadata: { format: format.to_s, include_internal: include_internal }
      )
      Omni::AuditLog.record!(
        action: 'inbox.chat_exported', actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Conversation', target_id: conversation.id,
        metadata: { format: format.to_s, include_internal: include_internal }, request: @request
      )
    end
  end
end
