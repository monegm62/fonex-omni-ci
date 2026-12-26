# frozen_string_literal: true

module Omni
  # A flow's messages into a conversation, as its bot (Phase 8 S5). They go out through the same
  # send services as any message, so the channel's own window check and Meta rules still apply.
  # Refusals: a person holds the conversation, or the channel's reply window is closed.
  class FlowMessagePoster
    MAX_ITEMS = 20

    def initialize(conversation:, actor:, system_event: nil)
      @conversation = conversation
      @actor = actor
      @system_event = system_event
    end

    # Call under the conversation's row lock: a person joining waits for the batch, or wins.
    def post!(items)
      unless items.is_a?(Array) && items.size.between?(1, MAX_ITEMS)
        raise Omni::FlowError.new('invalid_items', "Send 1 to #{MAX_ITEMS} items")
      end

      parsed = items.map { |item| Omni::FlowItem.new(item) }
      channel = guard!
      unless Conversations::MessageWindowService.new(@conversation, automated: true).can_reply?
        raise Omni::FlowError.new('window_closed', 'The reply window of this channel is over', status: :conflict)
      end

      batch = parsed.filter_map { |item| item.message_for(channel) }
      notice = Omni::BotNotice.text_for(@conversation) if batch.any?
      return deliver_in_order(batch) unless notice

      deliver_in_order([{ content: notice, content_attributes: { 'omni_kind' => 'bot_notice' } }, *batch]).drop(1)
    end

    # Who may be written to at all, window aside (a template send checks this too). => channel
    def guard!
      config = Omni::InboundDispatcher.channel_config(@conversation.inbox_id)
      raise Omni::FlowError.new('unsupported_channel', 'Flows do not send on this channel') unless config
      raise Omni::FlowError.new('contact_blocked', 'This contact is blocked') if @conversation.contact&.blocked?

      unless Omni::ConversationOwner.may_act?(@conversation, @system_event)
        raise Omni::FlowError.new('human_owns', 'This conversation is not the flow\'s to answer', status: :conflict)
      end

      Omni::InboundDispatcher.channel_of(@conversation, config)
    end

    def create!(content:, content_type: 'text', content_attributes: {}, **rest)
      marks = { 'omni_automated' => true, 'flow_run_id' => @actor.run_id, 'omni_system_event' => @system_event }
      @conversation.messages.create!(
        account_id: @conversation.account_id, inbox_id: @conversation.inbox_id, sender: @actor.agent_bot,
        message_type: :outgoing, content: content, content_type: content_type,
        content_attributes: content_attributes.merge(marks).compact, **rest
      )
    end

    private

    # One send job for the whole batch: separate jobs could overtake each other on the way to the
    # channel. The last message releases it, after the commit that created them all.
    def deliver_in_order(batch)
      return batch.map { |attributes| create!(**attributes) } if batch.size < 2

      @conversation.transaction do
        messages = batch.map { |attributes| create!(**attributes, omni_batch: []) }
        messages.last.omni_batch = messages.map(&:id)
        messages
      end
    end
  end
end
