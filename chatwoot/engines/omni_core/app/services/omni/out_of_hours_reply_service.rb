# frozen_string_literal: true

module Omni
  # Sends the workspace's Language Editor `auto_reply_texts.out_of_hours` message
  # at most ONCE per conversation session when outside working hours (Phase 11 P11.3).
  # Guards:
  # - Atomic lock on a fresh Conversation row so concurrent messages send 1 reply.
  # - Never blocks the conversation from entering the workgroup queue.
  # - On AI-agent channels, skipped on inbound; sent only at handover (:handover).
  # - Never outside Meta's 24-hour customer-care window (`can_reply?`).
  # - Never as a reply to a campaign stop keyword.
  class OutOfHoursReplyService
    EVENT_TYPE = 'out_of_hours_replied'

    def self.maybe_send!(conversation, message: nil, reason: :inbound, now: Time.current)
      new(conversation: conversation, message: message, reason: reason, now: now).call
    end

    def initialize(conversation:, message: nil, reason: :inbound, now: Time.current)
      @conversation = conversation
      @message = message
      @reason = reason
      @now = now
    end

    def call
      return false if @conversation.blank? || @conversation.resolved?
      return false if legacy_inbox_reply_handles_it?
      return false if Omni::WorkingHours.open_at?(@now, account: account, inbox: @conversation.inbox, workgroup: workgroup)
      return false if stop_keyword_message?
      return false unless @conversation.can_reply?
      return false if defer_to_ai?

      send_once_per_session!
    rescue StandardError => e
      Rails.logger.warn("[Omni::OutOfHoursReplyService] failed conv_id=#{@conversation&.id} error=#{e.class}: #{e.message}")
      false
    end

    private

    # Leave legacy Chatwoot inbox out-of-office messages untouched until workspace
    # or workgroup hours are configured in Phase 11 (avoids shadowing/double reply).
    def legacy_inbox_reply_handles_it?
      Omni::WorkingHours.effective_source(account: account, workgroup: workgroup) == 'always_open' &&
        @conversation.inbox&.working_hours_enabled? &&
        @conversation.inbox.out_of_office_message.present?
    end

    def account
      @account ||= @conversation.account
    end

    def workgroup
      return @workgroup if defined?(@workgroup)

      @workgroup = if @conversation.team_id.present?
                     Omni::Workgroup.for_account(account.id).find_by(chatwoot_team_id: @conversation.team_id)
                   end
      @workgroup ||= Omni::RoutingRule.for_account(account.id).where(inbox_id: @conversation.inbox_id)
                                      .enabled_rules.includes(:workgroup).first&.workgroup
    end

    def stop_keyword_message?
      return false if @message.blank?
      return true if Omni::CampaignKeywordOptOutHandler.stop_message?(@message)

      Omni::ConversationEvent.for_account(account.id)
                             .where(conversation_id: @conversation.id, event_type: 'campaign_opt_out')
                             .exists?(["metadata->>'message_id' = ?", @message.id.to_s])
    end

    def defer_to_ai?
      return false unless @reason == :inbound
      return false unless Omni::AiChannelRuntime.enabled?
      return false unless Omni::AiChannelRuntime.available_to_ai?(@conversation)

      Omni::AiChannelRuntime.assignment_for(@conversation).present?
    rescue StandardError
      false
    end

    def send_once_per_session!
      text, locale = resolve_reply_text
      return false if text.blank?

      # Always lock a fresh tenant-scoped record (ActiveRecord 8 rejects locking dirty records).
      locked = ::Conversation.where(account_id: account.id).find(@conversation.id)
      locked.with_lock do
        next false if already_sent_in_session?(locked.id)

        Omni::ConversationEvent.record!(
          account: account, conversation: locked, event_type: EVENT_TYPE,
          summary: 'Sent out-of-hours auto-reply',
          metadata: { locale: locale, reason: @reason.to_s, message_id: @message&.id }.compact,
          occurred_at: @now
        )
        locked.messages.create!(
          account: account, inbox: locked.inbox, message_type: :outgoing, private: false,
          content: text, content_attributes: { 'omni_kind' => 'out_of_hours' }
        )
        true
      end
    end

    def already_sent_in_session?(conversation_id)
      ActiveRecord::Base.uncached do
        events = Omni::ConversationEvent.for_account(account.id).where(conversation_id: conversation_id)
        last_resolved = events.where(event_type: 'resolved').maximum(:occurred_at)
        sent = events.where(event_type: EVENT_TYPE)
        sent = sent.where(Omni::ConversationEvent.arel_table[:occurred_at].gteq(last_resolved)) if last_resolved
        sent.exists?
      end
    end

    def resolve_reply_text
      setting = Omni::WorkspaceSetting.find_by(account_id: account.id) || Omni::WorkspaceSetting.new(account_id: account.id)
      texts = setting.resolved_auto_reply_texts
      extra = @conversation.contact&.additional_attributes || {}
      preferred = (extra['preferred_language'].presence || extra['preferred_locale'].presence || setting.default_locale).to_s
      locale = if texts.key?(preferred)
                 preferred
               elsif texts.key?('en')
                 'en'
               else
                 texts.keys.first
               end
      text = texts.dig(locale, 'out_of_hours').to_s.strip
      [text, locale]
    end
  end
end
