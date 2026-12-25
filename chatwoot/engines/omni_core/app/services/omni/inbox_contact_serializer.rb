# frozen_string_literal: true

module Omni
  # Serializes contact profiles, sessions, attachments, and initials for Unified Inbox.
  class InboxContactSerializer
    def initialize(setting:, workgroups:, labels:)
      @setting = setting
      @workgroups = workgroups
      @labels = labels
    end

    def serialize_summary(contact)
      return nil unless contact

      {
        id: contact.id, name: contact.name.presence || 'Visitor',
        email: contact.email, phone_number: contact.phone_number,
        initials: initials_for(contact.name)
      }
    end

    def serialize_full(contact)
      return nil unless contact

      attrs = contact.additional_attributes || {}
      show_meta = @setting.resolved_livechat_settings[:show_metadata]
      {
        id: contact.id, name: contact.name.presence || 'Visitor',
        email: contact.email.presence || attrs['unverified_email'],
        phone_number: contact.phone_number.presence || attrs['unverified_phone'],
        initials: initials_for(contact.name),
        tags: contact.label_list.to_a,
        gender: attrs['gender'], age: attrs['age'],
        preferred_language: attrs['preferred_locale'] || attrs['preferred_language'],
        country: attrs['country'] || contact.country_code.presence,
        location: contact.location.presence,
        custom_attributes: show_meta ? (contact.custom_attributes || {}) : {},
        metadata: show_meta ? attrs : {}
      }
    end

    def serialize_attachment(att, message_id = nil)
      blob = att.file.attached? ? att.file.blob : nil
      {
        id: att.id, message_id: message_id || att.message_id,
        file_type: att.file_type,
        filename: blob&.filename&.to_s || "attachment-#{att.id}",
        content_type: blob&.content_type || 'application/octet-stream',
        byte_size: blob&.byte_size.to_i,
        data_url: att.try(:download_url).presence || att.external_url,
        created_at: att.created_at.iso8601
      }
    end

    def serialize_session(conv)
      wg = @workgroups[conv.team_id]
      {
        conversation_id: conv.id, display_id: conv.display_id, status: conv.status,
        workgroup_name: wg&.name,
        labels: serialize_labels(conv.cached_label_list_array),
        started_at: conv.created_at.iso8601,
        ended_at: conv.resolved? ? (conv.status_changed_at || conv.updated_at).iso8601 : nil,
        messages_count: conv.messages.where(private: false).count
      }
    end

    def serialize_labels(slugs)
      Array(slugs).map do |slug|
        lbl = @labels[slug]
        { id: lbl&.id, slug: slug, title: lbl&.title || slug, color: lbl&.color || '#0C646E' }
      end
    end

    def initials_for(name)
      parts = name.to_s.strip.split(/\s+/)
      return 'U' if parts.empty?

      parts.first(2).map { |p| p[0].upcase }.join
    end
  end
end
