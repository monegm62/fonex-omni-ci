# frozen_string_literal: true

module Omni
  # Incoming customer message → the inbox's AI Agent may answer it (Phase 7 S6).
  # The callback only marks the conversation and enqueues Omni::AiReplyJob; the
  # job calls omni-ai, never the web or webhook thread.
  module MessageAiHookConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_ai_request_run
    end

    private

    def omni_ai_request_run
      Omni::AiChannelRuntime.request_run!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageAiHookConcern] AI run request failed for message #{id}: #{e.class}: #{e.message}")
    end
  end
end
