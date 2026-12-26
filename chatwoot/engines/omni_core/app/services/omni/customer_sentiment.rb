# frozen_string_literal: true

module Omni
  # Q3 customer sentiment orchestration, validation, human correction, and live updates.
  # Never used for routing, priority, or reports.
  module CustomerSentiment
    DEBOUNCE = 10.seconds
    MAX_MESSAGES = 6
    MAX_MESSAGE_CHARS = 1000
    MAX_EVIDENCE_CHARS = 300
    EVENT = 'omni.conversation.sentiment_updated'

    module_function

    def switch_on?(account_id)
      Omni::WorkspaceSetting.find_by(account_id: account_id)&.resolved_ai_switches&.dig(:customer_sentiment_enabled) == true
    end

    def schedule!(message, after_transcript: false)
      return unless message.incoming? && !message.private? && CompanyStatus.active?(message.account_id) && switch_on?(message.account_id)
      return if message.conversation.resolved? || (!after_transcript && Omni::VoiceTranscription.eligible?(message))

      Omni::SentimentRequestJob.set(wait: DEBOUNCE).perform_later(message.id)
    end

    def latest_incoming_id(conversation)
      conversation.messages.where(private: false, message_type: :incoming).maximum(:id)
    end

    def messages_for_ai(conversation)
      rows = conversation.messages.where(private: false, message_type: :incoming)
                         .includes(:attachments).reorder(created_at: :desc, id: :desc).limit(MAX_MESSAGES).to_a.reverse
      rows.filter_map { |msg| (t = customer_text(msg)).empty? ? nil : { id: msg.id, content: t.truncate(MAX_MESSAGE_CHARS) } }
    end

    def transcript_pending?(conversation)
      latest = conversation.messages.where(private: false, message_type: :incoming)
                           .includes(:attachments).reorder(created_at: :desc, id: :desc).first
      latest.present? && Omni::VoiceTranscription.pending?(latest)
    end

    def apply_ai_result!(conversation, message_id:, sentiment:, evidence_message_ids:)
      msg_id = Integer(message_id.to_s, exception: false)
      return false unless msg_id&.positive? && Omni::ConversationSentiment::VALUES.include?(sentiment.to_s)

      clean_sentiment, clean_ids = validate_evidence(conversation, sentiment.to_s, evidence_message_ids)
      record = find_or_init_record!(conversation)
      applied = false
      record.with_lock do
        next if record.ai_message_id.present? && msg_id < record.ai_message_id

        record.update!(ai_sentiment: clean_sentiment, ai_message_id: msg_id, evidence_message_ids: clean_ids)
        applied = true
      end
      broadcast!(conversation, record) if applied
      applied
    end

    def apply_human_override!(conversation, user:, sentiment:)
      value = sentiment.to_s
      raise ArgumentError, 'Invalid sentiment value' unless Omni::ConversationSentiment::OVERRIDE_VALUES.include?(value)

      record = find_or_init_record!(conversation)
      latest_id = latest_incoming_id(conversation).to_i
      record.with_lock do
        record.update!(human_sentiment: value, human_user_id: user.id, human_updated_at: Time.current,
                       override_after_message_id: [latest_id, record.ai_message_id.to_i].max)
      end
      broadcast!(conversation, record)
      record
    end

    def serialize(record, evidence_by_id: nil)
      return nil unless record&.effective_value.present?

      ids = Array(record.evidence_message_ids).map(&:to_i)
      evidence = evidence_by_id ? ids.filter_map { |mid| serialize_evidence(evidence_by_id[mid]) } : []
      { value: record.effective_value, source: record.effective_source, ai_sentiment: record.ai_sentiment,
        human_sentiment: record.human_sentiment, message_id: record.ai_message_id, evidence_message_ids: ids, evidence: evidence }
    end

    def evidence_map(conversation, record)
      ids = record ? Array(record.evidence_message_ids).map(&:to_i) : []
      ids.empty? ? {} : conversation.messages.where(private: false, message_type: :incoming, id: ids).index_by(&:id)
    end

    def broadcast!(conversation, record)
      inbox_tokens = ::InboxMember.where(inbox_id: conversation.inbox_id).joins(:user).pluck('users.pubsub_token')
      admin_tokens = conversation.account.administrators.pluck(:pubsub_token)
      tokens = (inbox_tokens + admin_tokens).compact.uniq
      non_collab = Omni::CollaboratorCable.within_workgroups(
        conversation, Omni::CollaboratorCable.without_collaborators(conversation.account_id, tokens)
      )
      if non_collab.any?
        payload = { account_id: conversation.account_id, conversation_id: conversation.display_id, id: conversation.id,
                    sentiment: serialize(record, evidence_by_id: evidence_map(conversation, record)) }
        ::ActionCableBroadcastJob.perform_later(non_collab, EVENT, payload)
      end
      Omni::CollaboratorCable.notify!(conversation)
    end

    def customer_text(message)
      data = Omni::VoiceTranscription.transcript(message)
      return data['text'].to_s.strip if data && data['status'] == 'done' && data['text'].present?
      return '' if Omni::VoiceTranscription.voice_attachment(message).present? && message.content.blank?

      message.content.to_s.strip
    end

    def validate_evidence(conversation, sentiment, raw_ids)
      return ['unknown', []] if sentiment == 'unknown' || !raw_ids.is_a?(Array)

      parsed = raw_ids.filter_map { |v| v.is_a?(Integer) && v.positive? ? v : nil }.uniq
      return ['unknown', []] if parsed.empty? || parsed.length != raw_ids.length

      valid = conversation.messages.where(account_id: conversation.account_id, private: false,
                                          message_type: :incoming, id: parsed).pluck(:id)
      (parsed - valid).empty? ? [sentiment, parsed] : ['unknown', []]
    end

    def find_or_init_record!(conversation)
      Omni::ConversationSentiment.find_or_create_by!(account_id: conversation.account_id, conversation_id: conversation.id)
    rescue ActiveRecord::RecordNotUnique
      Omni::ConversationSentiment.find_by!(account_id: conversation.account_id, conversation_id: conversation.id)
    end

    def serialize_evidence(msg)
      msg ? { id: msg.id, content: customer_text(msg).truncate(MAX_EVIDENCE_CHARS) } : nil
    end
  end
end
