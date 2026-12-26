# frozen_string_literal: true

module Omni
  # What the counters of the inbox knew of a conversation before a commit. `previous_changes` holds the last save only,
  # and one commit can hold several.
  module ConversationLiveConcern
    extend ActiveSupport::Concern

    # The customer's last message, where whoever asks has read it (Omni::InboxRows).
    attr_accessor :omni_last_incoming

    included do
      has_one :omni_sentiment, class_name: 'Omni::ConversationSentiment', dependent: nil, inverse_of: :conversation
      before_update :omni_keep_state_before
      after_rollback { @omni_state_before = nil }
    end

    # Once for each commit: the next event of the same commit must not count again.
    def omni_take_state_before
      @omni_state_before.tap { @omni_state_before = nil }
    end

    private

    def omni_keep_state_before
      return if @omni_state_before

      @omni_state_before = Omni::LiveInbox::STATE.index_with { |name| attribute_in_database(name) }
    end
  end
end
