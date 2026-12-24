# frozen_string_literal: true

module Omni
  # Latest AI customer sentiment and optional employee correction for a conversation (Q3).
  # Corrections stay alongside the AI value as accuracy data and win until a newer
  # customer message is evaluated.
  class ConversationSentiment < ApplicationRecord
    self.table_name = 'omni.conversation_sentiments'

    VALUES = %w[negative neutral positive unknown].freeze
    OVERRIDE_VALUES = %w[negative neutral positive].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :human_user, class_name: '::User', optional: true

    validates :conversation_id, uniqueness: { scope: :account_id }
    validates :ai_sentiment, inclusion: { in: VALUES }, allow_nil: true
    validates :human_sentiment, inclusion: { in: OVERRIDE_VALUES }, allow_nil: true

    def human_active?
      human_sentiment.present? && (ai_message_id.nil? || ai_message_id <= override_after_message_id.to_i)
    end

    def effective_value
      human_active? ? human_sentiment : ai_sentiment
    end

    def effective_source
      human_active? ? 'human' : 'ai'
    end
  end
end
