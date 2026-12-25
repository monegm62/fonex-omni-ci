# frozen_string_literal: true

module Omni
  module PublicApi
    # What the public API and the webhooks say about a record. Every field is named here on purpose:
    # a new column never becomes public by itself.
    class Serializer
      TEXT_LIMIT = 20_000
      AGENT_SENDERS = { 'User' => 'agent', 'Contact' => 'contact' }.freeze

      # `can`: may the reader see that part? Webhooks see everything a webhook is ever sent.
      def initialize(setting, can: ->(_permission) { true })
        @account_id = setting.account_id
        @mask = Omni::PersonalDataMask.new(setting)
        @can = can
      end

      def contact(record)
        extra = record.additional_attributes || {}
        {
          id: record.id, name: @mask.text(record.name), email: @mask.email(record.email), phone_number: @mask.phone(record.phone_number),
          city: @mask.text(extra['city'].presence), country: @mask.text(extra['country'].presence),
          preferred_language: extra['preferred_language'].presence,
          custom_attributes: custom_fields('contact', record.custom_attributes), **labels(record.label_list),
          last_activity_at: record.last_activity_at&.iso8601, **times(record)
        }
      end

      def conversation(record)
        {
          id: record.id, number: record.display_id, status: record.status, priority: record.priority,
          channel: channel(record.inbox), contact_id: record.contact_id, assignee_id: record.assignee_id,
          workgroup_id: workgroups[record.team_id], **labels(record.cached_label_list_array),
          last_activity_at: record.last_activity_at&.iso8601, **times(record)
        }
      end

      def message(record)
        full = Omni::MentionNotice.plain(record.content)
        {
          id: record.id, conversation_id: record.conversation_id, kind: kind_of(record),
          direction: record.incoming? ? 'incoming' : 'outgoing',
          text: @mask.text(full.first(TEXT_LIMIT)), text_cut: full.size > TEXT_LIMIT,
          sender: { type: sender_type(record), id: record.sender_id }, status: record.status,
          attachments: record.attachments.map { |file| attachment(file) }, created_at: record.created_at.iso8601
        }
      end

      def ticket(record)
        {
          id: record.id, number: record.display_number, subject: @mask.text(record.subject),
          description: @mask.text(plain_text(record.description_html)), type: record.ticket_type, status: record.status,
          priority: record.priority, contact_id: record.contact_id, conversation_id: record.conversation_id,
          assignee_id: record.assignee_id, workgroup_id: record.workgroup_id, due_at: record.due_at&.iso8601,
          custom_attributes: custom_fields('ticket', record.custom_attributes), **times(record)
        }
      end

      def label(record)
        { id: record.id, name: record.title, color: record.color, conversations: conversation_labels.include?(record.title) }
      end

      def survey(record)
        {
          conversation_id: record.conversation_id, contact_id: record.contact_id, rating: record.rating,
          comment: @mask.text(record.feedback_message.to_s.first(TEXT_LIMIT).presence), answered_at: record.updated_at.iso8601
        }
      end

      private

      def times(record)
        { created_at: record.created_at.iso8601, updated_at: record.updated_at.iso8601 }
      end

      def labels(names)
        @can.call('labels:read') ? { labels: names.to_a } : {}
      end

      # Only the fields an Admin defined: other keys belong to the channels and the product.
      def custom_fields(entity, stored)
        keys = (@custom_keys ||= {})[entity] ||= Fields.keys(@account_id, entity)
        (stored || {}).slice(*keys).transform_values { |value| @mask.value(value) }
      end

      def channel(inbox)
        config = (@channels ||= Omni::ChannelConfig.where(account_id: @account_id).index_by(&:inbox_id))[inbox.id]
        { id: inbox.id, name: config&.brand_label.presence || inbox.name,
          kind: config&.channel_kind || inbox.channel_type.to_s.demodulize.underscore }
      end

      def workgroups
        @workgroups ||= Omni::Workgroup.for_account(@account_id).where.not(chatwoot_team_id: nil).pluck(:chatwoot_team_id, :id).to_h
      end

      def conversation_labels
        @conversation_labels ||= Omni::ConversationLabel.for_account(@account_id).pluck(:slug).to_set
      end

      def kind_of(record)
        return record.content_attributes['omni_kind'].presence || 'whisper' if record.private?

        record.template? ? 'template' : 'message'
      end

      # `api` lets an integration skip the messages it sent itself.
      def sender_type(record)
        return 'api' if record.sender_type == 'AgentBot' && api_bots.include?(record.sender_id)

        AGENT_SENDERS.fetch(record.sender_type, 'bot')
      end

      def api_bots
        @api_bots ||= Omni::ApiKey.for_account(@account_id).where.not(agent_bot_id: nil).pluck(:agent_bot_id).to_set
      end

      # No address and no name of the file: both would go around the masking.
      def attachment(file)
        blob = file.file.attached? ? file.file.blob : nil
        { id: file.id, type: file.file_type, content_type: blob&.content_type, byte_size: blob&.byte_size }
      end

      def plain_text(html)
        Nokogiri::HTML5.fragment(html.to_s.gsub(%r{<br\s*/?>|</p>|</li>}, "\n")).text.strip.first(TEXT_LIMIT)
      end
    end
  end
end
