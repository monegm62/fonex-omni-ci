# frozen_string_literal: true

module Omni
  # Serializes Realtime Monitor Tab 3 — Interactions [37] rows in batches (zero N+1 queries).
  class MonitorInteractionSerializer
    P = Omni::MonitorStatusPredicates

    def initialize(account:, user:, visibility:)
      @account = account
      @user = user
      @visibility = visibility
    end

    def serialize_batch(convs)
      return [] if convs.empty?

      active_entries = Omni::QueueEntry.for_account(@account.id).where(conversation_id: convs.map(&:id)).active
                                       .index_by(&:conversation_id)
      channels = Omni::ChannelConfig.for_account(@account.id).index_by(&:inbox_id)
      # A limited supervisor does not learn the names of other workgroups (as in MonitorRowBuilder).
      wgs_by_id = @visibility.scope_workgroups(Omni::Workgroup.for_account(@account.id)).index_by(&:id)
      wgs_by_team = wgs_by_id.values.select(&:chatwoot_team_id).index_by(&:chatwoot_team_id)
      labels_map = Omni::ConversationLabel.for_account(@account.id).index_by(&:slug)

      convs.map do |conv|
        entry = active_entries[conv.id]
        workgroup = (entry ? wgs_by_id[entry.workgroup_id] : nil) || wgs_by_team[conv.team_id]
        build_hash(conv: conv, entry: entry, workgroup: workgroup, cfg: channels[conv.inbox_id], labels_map: labels_map)
      end
    end

    private

    def build_hash(conv:, entry:, workgroup:, cfg:, labels_map:)
      {
        id: conv.id, display_id: conv.display_id,
        monitor_status: P.classify_conversation(conv, active_entry: entry),
        chatwoot_status: conv.status,
        contact: serialize_contact(conv.contact),
        channel: {
          id: cfg&.id || conv.inbox_id, inbox_id: conv.inbox_id,
          name: cfg&.brand_label.presence || conv.inbox&.name,
          kind: cfg&.channel_kind || conv.inbox&.channel_type.to_s.demodulize.underscore
        },
        workgroup: workgroup ? { id: workgroup.id, name: workgroup.name } : nil,
        assignee: serialize_assignee(conv.assignee),
        labels: serialize_labels(conv.cached_label_list_array, labels_map),
        created_at: conv.created_at.iso8601,
        last_activity_at: conv.last_activity_at&.iso8601 || conv.created_at.iso8601,
        waiting_since: conv.waiting_since&.iso8601,
        can_open_live: conv.assignee_id == @user.id
      }
    end

    def serialize_contact(contact)
      return nil unless contact

      { id: contact.id, name: contact.name, email: contact.email,
        phone_number: contact.phone_number, initials: initials_for(contact.name) }
    end

    def serialize_assignee(user)
      return nil unless user

      { id: user.id, name: user.display_name.presence || user.name, initials: initials_for(user.name) }
    end

    def serialize_labels(slugs, labels_map)
      Array(slugs).map do |slug|
        lbl = labels_map[slug]
        { slug: slug, title: lbl&.title || slug.tr('_-', ' ').titleize, color: lbl&.color || '#1B2559' }
      end
    end

    def initials_for(name)
      parts = name.to_s.strip.split(/\s+/)
      parts.empty? ? 'U' : parts.first(2).map { |p| p[0].upcase }.join
    end
  end
end
