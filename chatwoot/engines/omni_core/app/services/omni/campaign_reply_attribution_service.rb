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
      inserter = Omni::CampaignReplyMessageInserter.new(message: @message, recipient: recipient)
      inserted_message = nil
      claimed = ActiveRecord::Base.transaction do
        rows = Omni::CampaignRecipient
               .for_account(@message.account_id)
               .where(id: recipient.id, replied_at: nil)
               .update_all(
                 replied_at: @message.created_at,
                 conversation_id: @message.conversation_id,
                 updated_at: Time.current
               )
        next false if rows.zero?

        inserted_message = inserter.insert!
        on_first_attribution!(recipient)
        true
      end
      return nil unless claimed

      inserter.broadcast!(inserted_message)
      recipient.reload
    end

    def on_first_attribution!(recipient)
      record_reply_event!(recipient)
      tag_conversation!(recipient.campaign_id)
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

    def tag_conversation!(campaign_id)
      # Load a fresh row so ActiveRecord 8 with_lock never fails on a dirty in-memory display_id.
      conv = ::Conversation.where(account_id: @message.account_id).find(@message.conversation_id)
      conv.with_lock do
        attrs = (conv.custom_attributes || {}).merge('campaign_id' => campaign_id)
        conv.update_columns(custom_attributes: attrs, updated_at: Time.current)
      end
    end
  end
end
