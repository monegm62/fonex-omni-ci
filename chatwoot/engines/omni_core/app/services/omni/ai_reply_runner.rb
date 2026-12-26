# frozen_string_literal: true

module Omni
  # One AI run for a conversation (Phase 7 S6): asks omni-ai for the reply and
  # applies its outcome — post the reply, hand over to humans, or note that a
  # tool call waits for approval. omni-ai down or failing → hand over, so the
  # customer is never left without an answer (design §7).
  class AiReplyRunner
    HISTORY_LIMIT = 20
    FAILURE_REASON = 'The AI Agent could not answer; a person takes over.'
    CAMPAIGN_HISTORY_SQL = <<~SQL.squish
      message_type IN (0, 1) OR (
        message_type = 3 AND NULLIF(messages.content_attributes #>> '{}', '')::jsonb ->> 'campaign_id' IS NOT NULL
      )
    SQL

    def initialize(account:, conversation:, client: Omni::AiServiceClient.new)
      @account = account
      @conversation = conversation
      @client = client
    end

    def run
      @conversation.reload
      return unless open_to_ai?

      assignment = Omni::AiChannelRuntime.assignment_for(@conversation, client: @client)
      return route_to_humans! unless assignment
      # A voice note arrived since the job was queued: its release asks again.
      return if Omni::VoiceTranscription.waiting_in?(@conversation)

      @actor = Omni::AiActor.for(account: @account, agent_id: assignment['agent_id'], agent_name: assignment['agent_name'])
      claim!(@actor)
      apply!(@actor, ask_omni_ai(assignment))
    rescue StandardError => e
      # The class only: messages can carry customer text.
      Rails.logger.error("[Omni::AiReplyRunner] run failed for conversation #{@conversation.id}: #{e.class}")
      raise unless @actor

      hand_over_after_failure!
    end

    private

    # The customer is never left with an AI that stopped answering. If even the
    # handover fails, the message stays pending and the job raises so Sidekiq retries.
    def hand_over_after_failure!
      @conversation.reload
      handover!(@actor, nil, FAILURE_REASON) if open_to_ai?
    rescue StandardError
      Omni::AiRunLock.new(@conversation.id).mark_pending!
      raise
    end

    def open_to_ai?
      @conversation.open? && Omni::AiChannelRuntime.available_to_ai?(@conversation)
    end

    # Routing skipped this conversation because the AI claimed it; when the inbox
    # no longer has an agent for it, queue it for humans as routing would have.
    def route_to_humans!
      Omni::RoutingEngine.new(account: @account).route_conversation!(@conversation)
    end

    def claim!(actor)
      return if @conversation.assignee_agent_bot_id == actor.agent_bot.id

      @conversation.update!(ai_assignee: actor.agent_bot)
    end

    def ask_omni_ai(assignment)
      @client.reply(account_id: @account.id, conversation_id: @conversation.id, payload: payload(assignment))
    rescue Omni::AiServiceClient::Error => e
      Rails.logger.error("[Omni::AiReplyRunner] omni-ai call failed for conversation #{@conversation.id}: #{e.class}")
      { 'status' => 'failed' }
    end

    def apply!(actor, response)
      @conversation.reload
      # A person joined, or a handover tool already ran, while omni-ai was working.
      return unless open_to_ai?

      poster = Omni::AiMessagePoster.new(conversation: @conversation, actor: actor)
      case response['status']
      when 'reply'
        post_reply(poster, response)
      when 'handover'
        # The model's own "a colleague will take over" reply, when that is why it hands over.
        post_reply(poster, response)
        handover!(actor, response.dig('handover', 'workgroup'), response.dig('handover', 'reason'),
                  summary: response.dig('handover', 'summary'))
      when 'awaiting_approval'
        poster.approval_note!(approval_note(actor, response))
        ask_again_after(response.dig('approval', 'expires_in'))
      else
        handover!(actor, nil, FAILURE_REASON)
      end
    end

    def post_reply(poster, response)
      content = response.dig('reply', 'content').to_s
      poster.reply!(content, run_id: response['run_id'], read_up_to: @read_up_to) if content.strip.present?
    end

    def handover!(actor, workgroup, reason, summary: nil)
      Omni::AiHandoverService.new(account: @account, conversation: @conversation, actor: actor)
                             .call(workgroup: workgroup, reason: reason, summary: summary)
    end

    # omni-ai hands the conversation over when it is asked after the time to decide. Without this the
    # customer waits until they write again.
    def ask_again_after(seconds)
      Omni::AiApprovalTimeoutJob.set(wait: ((seconds || 300).to_i + 5).seconds).perform_later(@account.id, @conversation.id)
    end

    def approval_note(actor, response)
      tool = response.dig('approval', 'tool_name').presence || 'a tool'
      "#{actor.name} is waiting for approval to run #{tool}."
    end

    def payload(assignment)
      inbox = @conversation.inbox
      {
        account_id: @account.id, conversation_id: @conversation.id, inbox_id: inbox.id,
        agent_id: assignment['agent_id'],
        channel: { type: inbox.channel_type, supports_cards: Omni::AiMessagePoster.cards_supported?(inbox) },
        contact: { id: @conversation.contact_id, name: @conversation.contact&.name },
        messages: recent_messages
      }
    end

    def recent_messages
      messages = @conversation.messages.where(private: false)
                              .where(CAMPAIGN_HISTORY_SQL)
                              .reorder(created_at: :desc, id: :desc).limit(HISTORY_LIMIT).includes(:attachments)
                              .to_a.reverse
      @read_up_to = messages.reject(&:template?).map(&:id).max
      unread_voice_notes_last(messages).map { |message| message_row(message) }
    end

    # A voice note that arrived while the last reply was being written was not read
    # by it: it goes after that reply, or omni-ai would take it as answered.
    def unread_voice_notes_last(messages)
      last_ai = messages.reverse.find { |m| Omni::MessageAuthor.kind(m) == 'bot' }
      read_up_to = last_ai && last_ai.content_attributes['omni_ai_read_up_to']
      return messages unless read_up_to

      late, rest = messages.partition do |m|
        m.incoming? && m.id > read_up_to.to_i && m.id < last_ai.id && Omni::VoiceTranscription.voice_attachment(m)
      end
      rest.insert(rest.index(last_ai) + 1, *late)
    end

    # A notice stays an 'agent' for an omni-ai that does not know `automatic` yet.
    def message_row(message)
      role = Omni::MessageAuthor.ai_role(message)
      {
        id: message.id, role: role == 'notice' ? 'agent' : role, automatic: role == 'notice',
        content: Omni::VoiceTranscription.content_for_ai(message), content_type: message.content_type,
        created_at: message.created_at.iso8601,
        attachments: message.attachments.map { |a| { id: a.id, file_type: a.file_type, url: a.download_url } }
      }
    end
  end
end
