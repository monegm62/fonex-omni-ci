# frozen_string_literal: true

module Omni
  class InboxSerializer
    def initialize(account:, user:, role:, setting: nil)
      @account = account
      @user = user
      @role = role.to_s
      @setting = setting || Omni::WorkspaceSetting.find_by(account_id: account.id) ||
                 Omni::WorkspaceSetting.new(account_id: account.id)
      @channel_configs = Omni::ChannelConfig.where(account_id: account.id).index_by(&:inbox_id)
      @workgroups = Omni::Workgroup.for_account(account.id).index_by(&:chatwoot_team_id)
      @labels = Omni::ConversationLabel.for_account(account.id).index_by(&:slug)
      @contact_serializer = Omni::InboxContactSerializer.new(
        setting: @setting, workgroups: @workgroups, labels: @labels
      )
    end

    def serialize_summary(conv, last_msg: nil, unread_count: 0, sentiment: nil, sla: nil)
      cfg = @channel_configs[conv.inbox_id]
      wg = @workgroups[conv.team_id]
      {
        id: conv.id, display_id: conv.display_id, status: conv.status,
        snoozed_until: conv.snoozed_until&.iso8601, priority: conv.priority,
        last_activity_at: conv.last_activity_at&.iso8601, created_at: conv.created_at.iso8601,
        waiting_since: waiting_since(conv),
        unread_count: unread_count.to_i, can_reply: conv.can_reply?,
        is_bot_handled: conv.pending? || conv.assignee_agent_bot_id.present?,
        channel: serialize_channel(conv.inbox, cfg),
        workgroup: wg ? { id: wg.id, name: wg.name, priority: wg.priority } : nil,
        assignee: serialize_user(conv.assignee),
        contact: @contact_serializer.serialize_summary(conv.contact),
        labels: @contact_serializer.serialize_labels(conv.cached_label_list_array),
        last_message: last_msg ? serialize_message_preview(last_msg) : nil,
        sentiment: Omni::CustomerSentiment.serialize(sentiment),
        from_ad: conv.omni_ad_referral.present?,
        **sla_fields(sla)
      }
    end

    # { id => Omni::SlaConversation } of the conversations; no query while the switch is Off.
    def sla_by_id(conversations)
      return {} unless @setting.sla_enabled

      Omni::SlaConversation.where(account_id: @account.id, conversation_id: conversations.map(&:id)).index_by(&:conversation_id)
    end

    def serialize_detail(conv, read_only: false)
      is_assignee = conv.assignee_id == @user.id
      active_entry = Omni::QueueEntry.for_account(@account.id).where(conversation_id: conv.id).active.first
      comments = Omni::SocialComment.where(account_id: @account.id, conversation_id: conv.id)
                                    .order(created_at: :desc).limit(10)

      sentiment_rec = Omni::ConversationSentiment.find_by(account_id: @account.id, conversation_id: conv.id)
      evidence = Omni::CustomerSentiment.evidence_map(conv, sentiment_rec)

      serialize_summary(conv, sentiment: sentiment_rec, sla: sla_by_id([conv])[conv.id]).merge(
        contact: @contact_serializer.serialize_full(conv.contact),
        sentiment: Omni::CustomerSentiment.serialize(sentiment_rec, evidence_by_id: evidence),
        read_only: read_only || !is_assignee,
        investigate_mode: read_only,
        is_assignee: is_assignee,
        requires_join: !read_only && !is_assignee,
        **composer_rights(conv, read_only),
        queue_entry: serialize_queue_entry(active_entry),
        social_comments: comments.map { |c| serialize_social_comment(c) },
        csat: Omni::Csat.latest(conv), last_event_id: Omni::ConversationEvent.last_shown_id(conv),
        messages_deleted_at: Omni::MessageRemoval.deleted_at(conv),
        ad_referral: conv.omni_ad_referral&.as_card,
        social_post: (Omni::PostMute.card(conv, user: @user, role: @role) if comments.any?)
      )
    end

    def serialize_message(msg)
      {
        id: msg.id, conversation_id: msg.conversation_id,
        content: msg.content.to_s, message_type: msg.message_type,
        mode: resolve_message_kind(msg), private: msg.private?, status: msg.status,
        external_error: msg.external_error.presence,
        sender_type: msg.sender_type, sender_id: msg.sender_id,
        sender_name: msg.sender&.try(:name) || (msg.incoming? ? 'Customer' : 'System'),
        sender_initials: @contact_serializer.initials_for(msg.sender&.try(:name)),
        content_attributes: public_attributes(msg),
        template_params: msg.additional_attributes&.dig('template_params'),
        attachments: msg.attachments.map { |a| @contact_serializer.serialize_attachment(a, msg.id) },
        created_at: msg.created_at.iso8601
      }
    end

    def serialize_event(event)
      {
        id: event.id, event_type: event.event_type, summary: event.summary,
        actor_user_id: event.actor_user_id, actor_name: event.actor_user&.name,
        metadata: event.metadata, occurred_at: event.occurred_at.iso8601
      }
    end

    delegate :serialize_attachment, :serialize_session, to: :@contact_serializer

    def serialize_contact_full(contact)
      @contact_serializer.serialize_full(contact)
    end

    def serialize_user(user)
      return nil unless user

      { id: user.id, name: user.display_name.presence || user.name, initials: @contact_serializer.initials_for(user.name) }
    end

    # The people of the Transfer window: no e-mail address.
    def serialize_receivers(users)
      roles = Omni::WorkspaceMembership.active.where(account_id: @account.id, user_id: users).pluck(:user_id, :role).to_h
      users.map { |user| { user_id: user.id, role: roles[user.id], **serialize_user(user).except(:id) } }
    end

    # A Collaborator never replies, joins or whispers, and may add a Note to any
    # conversation they can open (a demoted member can still be the assignee).
    def composer_rights(conv, investigate)
      may_reply = !investigate && Omni::Rbac.can?(@role, :inbox_reply)
      is_assignee = conv.assignee_id == @user.id
      supervises = Omni::Rbac.at_least?(@role, 'supervisor')
      can_whisper = may_reply && (is_assignee || supervises)
      {
        can_join: may_reply && !is_assignee && (conv.assignee_id.nil? || supervises),
        can_whisper: can_whisper,
        can_note: can_whisper || (!investigate && @role == 'collaborator'),
        can_write: may_reply && is_assignee
      }
    end

    private

    def sla_fields(row)
      @setting.sla_enabled ? { sla: row&.serialize } : {}
    end

    # Since the customer's first message without an answer. Only where a person must answer:
    # not with the bot, not snoozed, not resolved.
    def waiting_since(conv)
      return unless conv.open? && conv.assignee_agent_bot_id.blank?

      conv.waiting_since&.iso8601
    end

    def serialize_channel(inbox, cfg)
      {
        id: cfg&.id || inbox.id, inbox_id: inbox.id,
        name: cfg&.brand_label.presence || inbox.name,
        kind: cfg&.channel_kind || inbox.channel_type.to_s.demodulize.underscore,
        product_catalog: Omni::Catalogue.enabled?(cfg)
      }
    end

    def serialize_message_preview(msg)
      missing = (msg.content_attributes || {})[Omni::MissingAttachmentRetryService::KEY]
      missing_type = missing.is_a?(Hash) ? missing['type'].presence : nil
      {
        id: msg.id, content: Omni::MentionNotice.plain(msg.content).truncate(140),
        has_attachment: msg.attachments.any?,
        missing_attachment_type: missing_type,
        message_type: msg.message_type,
        created_at: msg.created_at.iso8601
      }
    end

    def serialize_queue_entry(entry)
      return nil unless entry

      {
        id: entry.id, status: entry.status, priority: entry.priority,
        handover_count: entry.handover_count, enqueued_at: entry.enqueued_at.iso8601,
        assigned_at: entry.assigned_at&.iso8601, handover_deadline_at: entry.handover_deadline_at&.iso8601
      }
    end

    def serialize_social_comment(comment)
      {
        id: comment.id, platform: comment.platform, author_name: comment.commenter_name,
        body: comment.body, is_hidden: comment.is_hidden, is_deleted: comment.is_deleted,
        replied_at: nil, replied_dm_at: comment.dm_replied_at&.iso8601
      }
    end

    def public_attributes(msg)
      attrs = Omni::MissingAttachmentRetryService.sanitize_for_api(msg.content_attributes, message_created_at: msg.created_at)
      referral = attrs.is_a?(Hash) ? attrs['referral'] : nil
      referral.is_a?(Hash) ? attrs.merge('referral' => referral.except('ctwa_clid')) : attrs
    end

    def resolve_message_kind(msg)
      return Omni::MessageAuthor.private_mode(msg) if msg.private?
      return 'activity' if msg.activity?
      return 'template' if msg.template?

      'message'
    end
  end
end
