# frozen_string_literal: true

module Omni
  # The AI Agent hands a conversation to humans (Phase 7 S6): the named
  # workgroup (id or name), else the conversation's own workgroup (its team),
  # else the inbox's routing rules. Records `bot_handover`, leaves the reason
  # as a private note and, when omni-ai sent one, the handover summary as a
  # second note (Phase 7 S7), starts the wait clock, and queues the
  # conversation through Omni::RoutingEngine.
  # A transfer event is not recorded: an AI handover is not an agent transfer.
  class AiHandoverService
    def initialize(account:, conversation:, actor:)
      @account = account
      @conversation = conversation
      @actor = actor
    end

    # notice: the code of a reason of ours, which the screen shows in the reader's language.
    def call(workgroup: nil, reason: nil, summary: nil, notice: nil)
      return { ok: true, status: 'already_with_human' } if Omni::AiChannelRuntime.held_by_human?(@conversation)

      target = find_workgroup(workgroup) || conversation_workgroup
      entry = ActiveRecord::Base.transaction do
        release_from_ai!
        poster = Omni::AiMessagePoster.new(conversation: @conversation, actor: @actor)
        if reason.present?
          poster.private_note!(reason,
                               attributes: Omni::NoteCodes.attributes(reason).merge({ 'omni_notice' => notice }.compact))
        end
        post_summary!(poster, summary)
        routed = Omni::RoutingEngine.new(account: @account).route_conversation!(@conversation, workgroup: target)
        record_event!(routed&.workgroup || target, reason)
        routed
      end
      Omni::MonitorSnapshotPublisher.notify!(account_id: @account.id, reason: 'conversation.bot_handover')
      result(entry, target)
    end

    private

    def post_summary!(poster, raw)
      summary = Omni::AiHandoverSummary.clean(raw)
      return unless summary

      poster.private_note!(Omni::AiHandoverSummary.note_text(summary, locale: @account.locale),
                           attributes: { 'omni_kind' => 'handover_summary', 'summary' => summary })
    end

    # Bot replies clear waiting_since (Chatwoot), so without this the Realtime
    # Monitor's "oldest wait" would not count the time the customer now waits for a person.
    def release_from_ai!
      @conversation.ai_assignee = nil
      @conversation.waiting_since = Time.current if @conversation.waiting_since.blank?
      @conversation.save! if @conversation.changed?
    end

    def find_workgroup(ref)
      return nil if ref.blank?

      scope = Omni::Workgroup.for_account(@account.id)
      return scope.find_by(id: ref.to_i) if ref.is_a?(Integer) || ref.to_s.match?(/\A\d+\z/)

      scope.find_by(Omni::Workgroup.arel_table[:name].lower.eq(ref.to_s.strip.downcase))
    end

    def conversation_workgroup
      return nil if @conversation.team_id.blank?

      Omni::Workgroup.for_account(@account.id).find_by(chatwoot_team_id: @conversation.team_id)
    end

    def record_event!(workgroup, reason)
      summary = workgroup ? "#{@actor.name} handed over to #{workgroup.name}" : "#{@actor.name} handed over to the team"
      Omni::ConversationEvent.record!(
        account: @account, conversation: @conversation, actor: @actor, event_type: 'bot_handover', summary: summary,
        metadata: { 'to_workgroup_id' => workgroup&.id, 'reason' => reason.to_s.truncate(500).presence }.compact
      )
    end

    def result(entry, target)
      workgroup = entry&.workgroup || target
      {
        ok: true, status: 'handover', routed: entry.present?,
        workgroup: workgroup && { id: workgroup.id, name: workgroup.name }
      }
    end
  end
end
