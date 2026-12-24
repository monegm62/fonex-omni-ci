# frozen_string_literal: true

module Omni
  # Attributes an inbound WhatsApp message to the right campaign recipient:
  # 1) context.id matching a recipient's wamid (even beyond the attribution window),
  # 2) otherwise the latest sent recipient for the same phone/BSUID HMAC on that inbox
  #    within campaign_reply_attribution_hours (default 72 h).
  # The first reply claims replied_at/conversation_id atomically (WHERE replied_at IS NULL).
  class CampaignReplyAttributionService
    ATTRIBUTABLE_STATUSES = %w[sent delivered read held unknown].freeze

    def self.handle!(message)
      new(message).call
    end

    def initialize(message)
      @message = message
    end

    def call
      return nil unless eligible_message?

      phone_hmacs, bsuid_hmac = Omni::CampaignRecipientIdentity.for_message(@message)
      return nil if phone_hmacs.empty? && bsuid_hmac.nil?

      recipient = find_recipient(phone_hmacs, bsuid_hmac)
      return nil unless recipient && recipient.replied_at.nil?

      claim_first_reply!(recipient)
    end

    private

    def eligible_message?
      @message.present? && @message.incoming? && !@message.private? && @message.inbox&.channel.is_a?(::Channel::Whatsapp)
    end

    def find_recipient(phone_hmacs, bsuid_hmac)
      scoped = Omni::CampaignRecipient
               .for_account(@message.account_id)
               .joins(:campaign)
               .merge(Omni::Campaign.where(account_id: @message.account_id, inbox_id: @message.inbox_id))
               .where(status: ATTRIBUTABLE_STATUSES)
      identity_scope = Omni::CampaignRecipientIdentity.matches_scope(scoped, phone_hmacs, bsuid_hmac)
      return nil unless identity_scope

      context_id = reply_context_id
      if context_id.present?
        by_ctx = identity_scope.find_by(wamid: context_id)
        return by_ctx if by_ctx
        # Do not attribute another campaign if context.id belongs to another customer's campaign message.
        return nil if scoped.exists?(wamid: context_id)
      end

      find_latest_in_window(identity_scope)
    end

    def reply_context_id
      @message.content_attributes.to_h.with_indifferent_access[:in_reply_to_external_id].to_s.presence
    end

    def find_latest_in_window(identity_scope)
      cutoff = @message.created_at - attribution_hours.hours
      identity_scope
        .where(sent_at: cutoff..@message.created_at)
        .order(sent_at: :desc, id: :desc)
        .first
    end

    def attribution_hours
      setting = Omni::WorkspaceSetting.find_by(account_id: @message.account_id)
      if setting
        setting.resolved_campaign_settings[:reply_attribution_hours]
      else
        Omni::WorkspaceSetting::DEFAULT_CAMPAIGN_REPLY_ATTRIBUTION_HOURS
      end
    end

    def claim_first_reply!(recipient)
      attributes_before = @message.content_attributes
      inserter = Omni::CampaignReplyMessageInserter.new(message: @message, recipient: recipient)
      inserted_message = nil
      claimed = ActiveRecord::Base.transaction do
        # A busy row must not hold up message dispatch: give up and let the retry job claim it.
        ActiveRecord::Base.connection.execute("SET LOCAL lock_timeout = '1s'")
        rows = Omni::CampaignRecipient
               .for_account(@message.account_id)
               .where(id: recipient.id, replied_at: nil)
               .update_all(
                 replied_at: @message.created_at,
                 conversation_id: @message.conversation_id,
                 updated_at: Time.current
               )
        next false if rows.zero?

        recipient.reload # the row is ours now: read the status a webhook may have moved since it was loaded
        # The conversation first, as every other writer does: messages and events lock its report row after it.
        tag_conversation!(recipient.campaign_id)
        inserted_message = inserter.insert!
        record_reply_event!(recipient)
        true
      end
      return nil unless claimed

      remember_tag(recipient.campaign_id)
      inserter.broadcast!(inserted_message)
      recipient
    rescue StandardError
      # The rollback removed the inserted row: the live event must not quote it.
      @message.content_attributes = attributes_before
      @message.clear_attribute_changes(%i[content_attributes])
      raise
    end

    def record_reply_event!(recipient)
      existing = Omni::ConversationEvent
                 .for_account(@message.account_id)
                 .where(conversation_id: @message.conversation_id, event_type: 'campaign_reply')
                 .exists?(["metadata->>'recipient_id' = ?", recipient.id.to_s])
      return if existing

      Omni::ConversationEvent.record!(
        account: @message.account,
        conversation: @message.conversation,
        event_type: 'campaign_reply',
        summary: "Customer replied to campaign ##{recipient.campaign_id}",
        metadata: {
          'campaign_id' => recipient.campaign_id,
          'recipient_id' => recipient.id,
          'message_id' => @message.id
        },
        occurred_at: @message.created_at
      )
    end

    # One UPDATE, no FOR UPDATE first: the claim's foreign key may already hold a key-share lock on
    # this row, so two campaigns upgrading it would deadlock. `||` keeps every other attribute.
    def tag_conversation!(campaign_id)
      sql = "custom_attributes = COALESCE(custom_attributes, '{}'::jsonb) || jsonb_build_object('campaign_id', ?::bigint), updated_at = ?"
      ::Conversation.where(account_id: @message.account_id, id: @message.conversation_id)
                    .update_all([sql, campaign_id, Time.current])
    end

    # The callbacks still to run on this message see the tag, and none of them writes the old value back.
    def remember_tag(campaign_id)
      conversation = @message.conversation
      conversation.custom_attributes = conversation.custom_attributes.to_h.merge('campaign_id' => campaign_id)
      conversation.clear_attribute_changes(%i[custom_attributes])
    end
  end
end
