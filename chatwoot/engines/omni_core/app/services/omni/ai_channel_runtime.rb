# frozen_string_literal: true

require 'zlib'

module Omni
  # Decides whether the inbox's AI Agent answers a conversation (Phase 7 design §7):
  # OMNI_AI_ENABLED is on, the inbox has an active channel agent in omni-ai, the
  # routing percentage picks the conversation (stable per conversation), and no
  # human holds it.
  module AiChannelRuntime
    module_function

    def enabled?
      ActiveModel::Type::Boolean.new.cast(ENV.fetch('OMNI_AI_ENABLED', 'false')) == true
    end

    # The channel agent for this conversation's inbox when it answers this conversation, else nil.
    def assignment_for(conversation, client: Omni::AiServiceClient.new)
      return nil unless enabled?
      # A reply on a comment channel reaches the customer only through the comment actions,
      # so an AI Agent there would answer nobody and keep people out of the conversation.
      return nil if Omni::ChannelConfig.find_by(inbox_id: conversation.inbox_id)&.comment_channel?

      agent = client.inbox_agent(account_id: conversation.account_id, inbox_id: conversation.inbox_id)
      return nil unless agent && agent['is_active'] == true && agent['agent_id'].present?
      return nil unless picks?(conversation.id, agent['routing_percentage'])

      agent
    end

    def picks?(conversation_id, percentage)
      (Zlib.crc32(conversation_id.to_s) % 100) < percentage.to_i.clamp(0, 100)
    end

    # A human holds the conversation: assigned, in a workgroup queue, or handed
    # over by an AI Agent since it was last resolved.
    def held_by_human?(conversation)
      conversation.assignee_id.present? ||
        Omni::QueueEntry.for_account(conversation.account_id).where(conversation_id: conversation.id).active.exists? ||
        handed_over?(conversation)
    end

    # Open to the AI: no human holds it and no other (non-Omni) bot is assigned.
    def available_to_ai?(conversation)
      return false if held_by_human?(conversation)
      return true if conversation.assignee_agent_bot_id.blank?

      Omni::AiAgentBot.ours?(account_id: conversation.account_id, agent_bot_id: conversation.assignee_agent_bot_id)
    end

    # Used by routing on create / reopen: the AI answers first, so humans are not queued yet.
    def claims?(conversation)
      enabled? && conversation.open? && available_to_ai?(conversation) && assignment_for(conversation).present?
    end

    # Called after an incoming message is committed; the job does the expensive checks.
    # A WhatsApp voice note being transcribed waits for its transcript (Phase 7
    # voice add-on): Omni::VoiceTranscription calls back with after_transcript: true.
    def request_run!(message, after_transcript: false)
      return unless enabled? && from_customer_of_active_company?(message)
      return if !after_transcript && Omni::VoiceTranscription.eligible?(message)

      conversation = message.conversation
      return if conversation.open? && !available_to_ai?(conversation)
      # A voice note still being transcribed goes first: its release asks for this run.
      return if Omni::VoiceTranscription.waiting_in?(conversation, except: (message.id if after_transcript))
      # A conversation our AI already holds still needs the job: it routes it to humans.
      return if conversation.assignee_agent_bot_id.blank? &&
                Omni::AiServiceClient.new.known_without_agent?(account_id: conversation.account_id, inbox_id: conversation.inbox_id)

      Omni::AiRunLock.new(conversation.id).mark_pending!
      Omni::AiReplyJob.perform_later(conversation.account_id, conversation.id)
    end

    def from_customer_of_active_company?(message)
      message.incoming? && !message.private? && Omni::CompanyStatus.active?(message.account_id)
    end

    def handed_over?(conversation)
      events = Omni::ConversationEvent.for_account(conversation.account_id).where(conversation_id: conversation.id)
      last_resolved_at = events.where(event_type: 'resolved').maximum(:occurred_at)
      handovers = events.where(event_type: 'bot_handover')
      handovers = handovers.where(Omni::ConversationEvent.arel_table[:occurred_at].gt(last_resolved_at)) if last_resolved_at
      handovers.exists?
    end
  end
end
