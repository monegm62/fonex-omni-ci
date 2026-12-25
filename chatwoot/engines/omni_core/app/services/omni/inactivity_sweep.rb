# frozen_string_literal: true

module Omni
  # B6: a customer who stops answering the bot is warned, then the conversation is closed. Never
  # where a person holds it, never before a bot answered the customer, never twice for one
  # message of theirs, and no text outside the channel's reply window (Meta's 24 hours).
  class InactivitySweep
    WARNING_EVENT = 'inactivity_warning'
    CLOSED_SUMMARY = 'Closed for inactivity'
    # omni-flows gives a decision six minutes; one more lets it hand the conversation over first.
    APPROVAL_WAIT = 7.minutes

    def self.run
      Omni::ChannelConfig.where(channel_kind: Omni::ChannelInactivityConcern::KINDS)
                         .where("omni.channel_configs.inactivity_settings ->> 'enabled' = 'true'")
                         .where(account_id: ::Account.active.select(:id))
                         .find_each { |config| new(config).call }
    end

    def initialize(config)
      @config = config
      settings = config.inactivity_settings
      @enabled_at = Time.iso8601(settings['enabled_at'])
      @warn_after = settings['warning_after_minutes']&.minutes
      @close_after = settings['close_after_minutes'].minutes
      @resumed_at = Omni::CompanyStatus.resumed_at(config.account_id)
      @warning_text = settings['warning_text']
      @closing_text = settings['closing_text']
    end

    def call
      candidates.find_each { |conversation| step(conversation) }
    end

    private

    # shortcut: every quiet unassigned conversation is looked at each minute; add a column with the
    # next due time if a channel ever holds thousands of them.
    def candidates
      quiet = [@warn_after, @close_after].compact.min
      Conversation.where(account_id: @config.account_id, inbox_id: @config.inbox_id, status: %i[open pending], assignee_id: nil)
                  .where(last_activity_at: @enabled_at..quiet.ago)
    end

    # The row lock makes a person joining, or a second sweep, wait or win.
    def step(conversation)
      event, key = conversation.with_lock { act(conversation) }
      return unless event

      Omni::FlowEvents.emit(conversation, event, event_id: "#{event}:#{conversation.id}:#{key}")
    rescue StandardError => e
      Rails.logger.error("[Omni::InactivitySweep] conversation #{conversation.id}: #{e.class}")
    end

    # => [the flow event to announce, the customer message it is about], or nil
    def act(conversation)
      return unless bot_held?(conversation)

      asked = last_customer_message(conversation)
      answered_at = asked && answered_at(conversation, asked)
      # The quiet time of a suspension does not count.
      answered_at &&= [answered_at, @resumed_at].compact.max
      return unless answered_at
      return if awaiting_approval?(conversation, asked)
      # Reopened with nothing new from the customer: it was already closed once for this message.
      return if resolved_since?(conversation, asked)

      warned = warning_of(conversation, asked)
      return warn!(conversation, asked, answered_at) if @warn_after && !warned

      close!(conversation, asked) if [warned&.occurred_at, answered_at].compact.max <= @close_after.ago
    end

    def bot_held?(conversation)
      (conversation.open? || conversation.pending?) && !conversation.contact&.blocked? &&
        Omni::AiChannelRuntime.available_to_ai?(conversation)
    end

    def last_customer_message(conversation)
      message = conversation.messages.where(message_type: :incoming, private: false).reorder(:id).last
      message if message && message.created_at >= @enabled_at
    end

    # When a bot last answered the customer. Nil when none did (a greeting or out-of-office notice
    # is not an answer), or when a person wrote: from the Inbox (User) or the channel's app (no sender).
    def answered_at(conversation, asked)
      replies = conversation.messages.where(private: false, message_type: :outgoing)
                            .where(::Message.arel_table[:id].gt(asked.id))
      # The out-of-hours notice has no sender either; content_attributes is read in Ruby (json column).
      return if replies.where(sender_type: ['User', nil]).any? { |reply| reply.content_attributes['omni_kind'] != 'out_of_hours' }

      replies.where(sender_type: 'AgentBot').maximum(:created_at)
    end

    # The newest thing the bot wrote is the note that asks the team to decide a tool call.
    def awaiting_approval?(conversation, asked)
      latest = conversation.messages.where(sender_type: 'AgentBot').where(::Message.arel_table[:id].gt(asked.id)).reorder(:id).last
      latest.present? && latest.created_at > APPROVAL_WAIT.ago && latest.content_attributes['omni_awaiting_approval'].present?
    end

    def resolved_since?(conversation, asked)
      Omni::ConversationEvent.for_account(conversation.account_id)
                             .where(conversation_id: conversation.id, event_type: 'resolved')
                             .where('occurred_at >= ?', asked.created_at).exists?
    end

    def warning_of(conversation, asked)
      Omni::ConversationEvent.for_account(conversation.account_id)
                             .where(conversation_id: conversation.id, event_type: WARNING_EVENT)
                             .where("metadata ->> 'message_id' = ?", asked.id.to_s).first
    end

    # Recorded even when nothing could be sent: the close counts from here, and it is not retried.
    def warn!(conversation, asked, answered_at)
      return unless answered_at <= @warn_after.ago

      send_text(conversation, @warning_text)
      record!(conversation, WARNING_EVENT, 'Inactivity warning', 'message_id' => asked.id)
      ['conversation_inactive', asked.id]
    end

    def close!(conversation, asked)
      send_text(conversation, @closing_text)
      conversation.update!(status: :resolved)
      record!(conversation, 'resolved', CLOSED_SUMMARY)
      ['conversation_auto_closed', asked.id]
    end

    def send_text(conversation, text)
      return if text.blank? || !Conversations::MessageWindowService.new(conversation, automated: true).can_reply?

      conversation.messages.create!(account_id: conversation.account_id, inbox_id: conversation.inbox_id,
                                    message_type: :template, content: text,
                                    content_attributes: { 'omni_automated' => true })
    end

    def record!(conversation, type, summary, metadata = {})
      Omni::ConversationEvent.record!(account: conversation.account, conversation: conversation, event_type: type,
                                      summary: summary, metadata: metadata)
    end
  end
end
