# frozen_string_literal: true

module Omni
  # What a visitor writes and reads in the web chat, mixed into Omni::WidgetSessionService.
  module WidgetMessages
    include ::FileTypeHelper

    SHOWN_MESSAGES = 100
    ECHO_ID = /\A[\w-]{8,64}\z/
    ECHO_PREFIX = 'web:'

    # echo_id: the visitor's own id of the message. Sent again, because the answer was lost, it gives the message we have.
    def create_visitor_message!(contact_inbox:, content:, locale: nil, attachment: nil, echo_id: nil)
      source_id = "#{ECHO_PREFIX}#{echo_id}" if ECHO_ID.match?(echo_id.to_s)
      known = sent_before(contact_inbox, source_id)
      return known if known

      message = build_visitor_message(contact_inbox, content, locale, source_id)
      blob = store_file!(message, attachment) if attachment
      save_once!(contact_inbox, message, locale).reload
    ensure
      blob.purge if blob && !message.persisted?
    end

    def serialize_messages(conversation)
      return [] unless conversation

      shown = conversation.messages.where(private: false, message_type: %i[incoming outgoing])
      shown.or(conversation.messages.input_csat.where(private: false))
           .includes(:sender, attachments: { file_attachment: :blob })
           .reorder(id: :desc).limit(SHOWN_MESSAGES).reverse.map { |m| serialize_message(m) }
    end

    def serialize_message(msg)
      survey_fields(msg).merge(
        id: msg.id,
        echo_id: echo_id_of(msg.source_id),
        content: msg.content,
        message_type: msg.message_type,
        sender_name: msg.sender&.try(:name) || 'Support',
        created_at: msg.created_at.iso8601,
        attachments: msg.attachments.map { |a| serialize_attachment(a) }
      )
    end

    private

    # The same address as over the cable: download_url ends after five minutes.
    def serialize_attachment(attachment)
      file = attachment.file
      {
        id: attachment.id,
        file_type: attachment.file_type,
        file_name: file.attached? ? file.filename.to_s : attachment.fallback_title,
        data_url: file.attached? ? attachment.file_url : attachment.external_url
      }
    end

    # One message of a visitor at a time. A refused message takes its new conversation with it.
    def save_once!(contact_inbox, message, locale)
      contact_inbox.with_lock('FOR NO KEY UPDATE') do
        sent_before(contact_inbox, message.source_id) || message.tap do
          message.conversation = find_open_conversation(contact_inbox) || create_conversation!(contact_inbox, locale)
          message.save!
        end
      end
    end

    def sent_before(contact_inbox, source_id)
      return if source_id.blank?

      ::Message.joins(:conversation).find_by(
        source_id: source_id, account_id: @channel_config.account_id, inbox_id: @channel_config.inbox_id,
        conversations: { contact_inbox_id: contact_inbox.id }
      )
    end

    def build_visitor_message(contact_inbox, content, locale, source_id)
      ::Message.new(
        account: @channel_config.account,
        inbox: @channel_config.inbox,
        sender: contact_inbox.contact,
        message_type: :incoming,
        content: content,
        source_id: source_id,
        echo_id: echo_id_of(source_id),
        content_attributes: locale.present? ? { 'visitor_locale' => locale.to_s } : {}
      )
    end

    def echo_id_of(source_id)
      source_id.delete_prefix(ECHO_PREFIX) if source_id.to_s.start_with?(ECHO_PREFIX)
    end

    # Stored before the message is saved, so that whoever hears of the message can read its file.
    def store_file!(message, uploaded)
      attachment = message.attachments.new(account_id: message.account_id)
      attachment.file.attach(uploaded)
      attachment.file_type = file_type(attachment.file.content_type)
      attachment.validate!
      ::ActiveStorage::Blob.create_and_upload!(
        io: uploaded.open, filename: uploaded.original_filename, content_type: uploaded.content_type
      ).tap { |blob| attachment.file.attach(blob) }
    end
  end
end
