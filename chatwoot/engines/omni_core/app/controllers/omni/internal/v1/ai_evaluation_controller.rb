# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Nightly AI evaluation feed for omni-ai (Phase 11 Q4).
      # Returns resolved text conversations in the requested UTC window with stable
      # author_id per human-agent message (never names) and excludes private notes and calls.
      #
      # GET /api/omni/internal/v1/ai_evaluation/conversations?from&to&after_id&limit
      class AiEvaluationController < BaseController
        DEFAULT_LIMIT = 50
        MAX_LIMIT = 100
        MAX_MESSAGES = 80
        MAX_CONTENT = 2000

        def conversations
          from, to = parse_window
          return render_window_error unless from && to && from < to

          limit = params[:limit].to_i.between?(1, MAX_LIMIT) ? params[:limit].to_i : DEFAULT_LIMIT
          rows = resolved_scope(from, to).limit(limit + 1).to_a
          page = rows.first(limit)
          items = page.reject { |rec| voice_channel?(rec) }.map { |rec| serialize_item(rec) }
          render json: { items: items, next_after_id: rows.size > limit ? page.last.id : nil }
        end

        private

        def resolved_scope(from, to)
          ::Conversation.where(account_id: service_account_id, status: :resolved, last_activity_at: from...to)
                        .where(::Conversation.arel_table[:id].gt(params[:after_id].to_i))
                        .includes(:inbox)
                        .reorder(:id)
        end

        def parse_window
          [params[:from], params[:to]].map { |value| Time.iso8601(value.to_s) }
        rescue ArgumentError
          [nil, nil]
        end

        def render_window_error
          render json: { ok: false, error: 'invalid_window', message: 'from and to must be ISO 8601 times, from before to' },
                 status: :unprocessable_entity
        end

        def voice_channel?(record)
          record.inbox&.channel_type.to_s.downcase.include?('voice')
        end

        def serialize_item(record)
          msgs = public_messages(record).filter_map { |msg| message_row(msg) }
          agent_ids = msgs.filter_map { |m| m[:role] == 'agent' ? m[:author_id] : nil }.uniq
          {
            conversation_id: record.id,
            display_id: record.display_id,
            inbox_id: record.inbox_id,
            assignee_id: record.assignee_id,
            resolved_at: record.last_activity_at.utc.iso8601,
            agent_user_ids: agent_ids,
            messages: msgs
          }
        end

        def public_messages(record)
          record.messages.where(private: false, message_type: %i[incoming outgoing])
                .includes(:attachments)
                .reorder(created_at: :desc, id: :desc)
                .limit(MAX_MESSAGES)
                .to_a
                .reverse
        end

        def message_row(message)
          content = message_text(message)
          return nil if content.empty?

          role = role_for(message)
          author_id = role == 'agent' && message.sender_type == 'User' ? message.sender_id : nil
          { id: message.id, role: role, author_id: author_id, content: content.truncate(MAX_CONTENT) }
        end

        def message_text(message)
          data = Omni::VoiceTranscription.transcript(message)
          return data['text'].to_s.strip if data && data['status'] == 'done' && data['text'].present?

          message.content.to_s.strip
        end

        def role_for(message)
          return 'customer' if message.incoming?
          return 'assistant' if message.sender_type == 'AgentBot' || automated_notice?(message)

          'agent'
        end

        def automated_notice?(message)
          attrs = message.content_attributes
          attrs.is_a?(Hash) && attrs['omni_kind'].present?
        end
      end
    end
  end
end
