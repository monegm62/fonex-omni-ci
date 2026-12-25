# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # The nightly Sales extraction of omni-ai (Phase 7 S7, docs/questions.md
      # Q-SALES-AI) reads the resolved conversations of a window and writes one
      # insight per conversation; omni-core stays the only writer of
      # omni.conversation_insights. The token's workspace is the only one read
      # or written.
      #
      # GET /api/omni/internal/v1/ai_extraction/conversations?from&to&after_id&limit
      #   -> { items: [{ conversation_id, last_activity_at, messages: [{ role, content }] }], next_after_id }
      # PUT /api/omni/internal/v1/conversation_insights/:conversation_id
      #   { classification, root_cause, lead_score, sales_value_cents, currency, confidence, evidence }
      #   -> { ok, insight } ({ ok, corrected: true, insight } untouched once a person corrected it)
      class AiExtractionController < BaseController
        DEFAULT_LIMIT = 50
        MAX_LIMIT = 100
        MAX_MESSAGES = 60
        MAX_CONTENT = 2000
        INSIGHT_FIELDS = %w[classification root_cause lead_score sales_value_cents currency confidence evidence].freeze

        def conversations
          from, to = window
          return render_error('invalid_window', 'from and to must be ISO 8601 times, from before to') unless from && to && from < to

          limit = params[:limit].to_i.between?(1, MAX_LIMIT) ? params[:limit].to_i : DEFAULT_LIMIT
          rows = ::Conversation.omni_not_erased.where(account_id: service_account_id, status: :resolved, last_activity_at: from...to)
                               .where(::Conversation.arel_table[:id].gt(params[:after_id].to_i))
                               .reorder(:id).limit(limit + 1).to_a
          page = rows.first(limit)
          render json: { items: page.map { |record| item(record) }, next_after_id: rows.size > limit ? page.last.id : nil }
        end

        def upsert_insight
          # Erased while the nightly run was reading it: 404, nothing is stored.
          record = ::Conversation.omni_not_erased.find_by!(account_id: service_account_id, id: params[:conversation_id])
          kept = Omni::ConversationInsight.find_by(account_id: service_account_id, conversation_id: record.id)
          # A person corrected it (wayfinder #22): the nightly run never overwrites that.
          return render json: { ok: true, corrected: true, insight: kept.slice(:id, *INSIGHT_FIELDS) } if kept&.corrected?

          insight, saved = save_insight(record.id)
          if saved
            render json: { ok: true, insight: insight.slice(:id, *INSIGHT_FIELDS) }
          else
            render_error('invalid_insight', insight.errors.full_messages.to_sentence)
          end
        end

        private

        # Two writes for one conversation at once both find no row; the loser's insert hits the
        # unique index (or the uniqueness validation) and is retried once as an update.
        def save_insight(conversation_id, retried: false)
          insight = Omni::ConversationInsight.find_or_initialize_by(account_id: service_account_id, conversation_id: conversation_id)
          insight.assign_attributes(insight_attributes.merge(extracted_at: Time.current))
          saved = insight.save
          return save_insight(conversation_id, retried: true) if !saved && !retried && insight.errors.of_kind?(:conversation_id, :taken)

          [insight, saved]
        rescue ActiveRecord::RecordNotUnique
          raise if retried

          save_insight(conversation_id, retried: true)
        end

        def window
          [params[:from], params[:to]].map { |value| Time.iso8601(value.to_s) }
        rescue ArgumentError
          [nil, nil]
        end

        def insight_attributes
          INSIGHT_FIELDS.index_with { |field| params[field].presence }
        end

        def item(record)
          messages = record.messages.where(private: false, message_type: %i[incoming outgoing])
                           .reorder(created_at: :desc, id: :desc).limit(MAX_MESSAGES).to_a.reverse
          {
            conversation_id: record.id, last_activity_at: record.last_activity_at.utc.iso8601,
            messages: messages.filter_map { |message| message_row(message) }
          }
        end

        def message_row(message)
          content = message.content.to_s.strip
          return nil if content.empty?

          role = if message.incoming? then 'customer'
                 elsif message.sender_type == 'AgentBot' then 'assistant'
                 else
                   'agent'
                 end
          { role: role, content: content.truncate(MAX_CONTENT) }
        end

        def render_error(code, message)
          render json: { ok: false, error: code, message: message }, status: :unprocessable_entity
        end
      end
    end
  end
end
