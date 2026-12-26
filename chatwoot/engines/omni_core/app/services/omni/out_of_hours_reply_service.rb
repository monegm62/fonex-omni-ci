# frozen_string_literal: true

module Omni
  # Sends the workspace's Language Editor `auto_reply_texts.out_of_hours` message
  # at most ONCE per conversation session outside Omni working hours (Phase 11 P11.3).
  # Never where no Omni hours are set, never to a chat a person handles or a flow answers,
  # never outside the channel's reply window, never blocking the workgroup queue.
  class OutOfHoursReplyService
    EVENT_TYPE = 'out_of_hours_replied'
    RECENT_REPLY = 15.minutes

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
      return false if @conversation.blank? || !Omni::CompanyStatus.active?(@conversation.account_id) || closed_for_good?
      return false unless outside_omni_hours?
      return false if handled_by_person?(@conversation)

      # A handover without a text: the guards judge the customer's last message.
      @message ||= @conversation.messages.where(message_type: :incoming, private: false).reorder(:id).last
      return false if unanswerable? || Omni::FlowWorkspace.owns_out_of_hours?(@conversation) || defer_to_ai?

      send_once_per_session!
    rescue StandardError => e
      Rails.logger.warn("[Omni::OutOfHoursReplyService] failed conv_id=#{@conversation&.id} error=#{e.class}: #{e.message}")
      false
    end

    private

    # The message callback runs before Chatwoot reopens the chat, so a message newer than the
    # resolve still counts. One that was there before the close does not.
    def reopening?
      @reason == :inbound && @message&.incoming? &&
        (@conversation.status_changed_at.nil? || @message.created_at >= @conversation.status_changed_at)
    end

    def closed_for_good?
      @conversation.resolved? && !reopening?
    end

    # An assignee who is not Ready and has not just replied is not handling the chat. Somebody who answers from
    # Meta's own app is.
    def handled_by_person?(conversation)
      return true if Omni::PersonElsewhere.holding?(conversation)

      conversation.assignee_id.present? && !absent_assignee?(conversation)
    end

    def absent_assignee?(conversation)
      return false if ready?(conversation.assignee_id)
      # The reopen takes the chat from them, whatever they wrote before it closed.
      return true if conversation.resolved? || conversation.snoozed?

      !conversation.messages.where(message_type: :outgoing, private: false, sender_type: 'User', sender_id: conversation.assignee_id)
                   .exists?(['created_at > ?', @now - RECENT_REPLY])
    end

    def ready?(user_id)
      Omni::AgentState.for_account(account.id).ready.exists?(user_id: user_id)
    end

    # The reopen takes the chat from an assignee who is not Ready (ConversationRoutingConcern).
    def stale_assignee?
      return false unless @conversation.assignee_id.present? && (@conversation.resolved? || @conversation.snoozed?)

      !ready?(@conversation.assignee_id)
    end

    def outside_omni_hours?
      Omni::WorkingHours.configured?(account: account, workgroup: workgroup) &&
        !Omni::WorkingHours.open_at?(@now, account: account, inbox: @conversation.inbox, workgroup: workgroup)
    end

    def unanswerable?
      return true if @conversation.contact&.blocked?
      return true if Omni::ChannelConfig.find_by(inbox_id: @conversation.inbox_id)&.comment_channel?
      return true if @message && (@message.auto_reply_email? || @message.voice_call? || stop_keyword_message?)

      !@conversation.can_reply?(automated: true)
    end

    def account
      @account ||= @conversation.account
    end

    def workgroup
      return @workgroup if defined?(@workgroup)

      @workgroup = Omni::Csat::AgentRequest.workgroup_of(@conversation) || Omni::RoutingRule.workgroup_for(@conversation)
    end

    def stop_keyword_message?
      return true if Omni::CampaignKeywordOptOutHandler.stop_message?(@message)

      Omni::ConversationEvent.for_account(account.id)
                             .where(conversation_id: @conversation.id, event_type: 'campaign_opt_out')
                             .exists?(["metadata->>'message_id' = ?", @message.id.to_s])
    end

    def defer_to_ai?
      return false unless @reason == :inbound && Omni::AiChannelRuntime.enabled?
      return false if Omni::Csat::AgentRequest.asked?(@conversation)
      return false unless stale_assignee? || Omni::AiChannelRuntime.available_to_ai?(@conversation)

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
        # Uncached: an assignment or a sent reply committed by another process must be seen.
        next false if already_sent_in_session?(locked.id) || ActiveRecord::Base.uncached { handled_by_person?(locked) }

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

    # The language a flow would speak (FlowMessagePayload), cut to its primary tag.
    def resolve_reply_text
      setting = Omni::WorkspaceSetting.find_by(account_id: account.id) || Omni::WorkspaceSetting.new(account_id: account.id)
      texts = setting.resolved_auto_reply_texts
      asked = Omni::FlowMessagePayload.new(@conversation, @message).language.to_s.split(/[-_]/).first.to_s.downcase
      locale = [asked, setting.default_locale, 'en'].find { |tag| texts.key?(tag) } || texts.keys.first
      [texts.dig(locale, 'out_of_hours').to_s.strip, locale]
    end
  end
end
