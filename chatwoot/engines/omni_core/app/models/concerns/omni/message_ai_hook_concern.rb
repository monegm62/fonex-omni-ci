# frozen_string_literal: true

module Omni
  # Incoming customer message → Omni::InboundDispatcher decides who answers it (Phase 8 S5);
  # with no active flow that is the Phase 7 AI Agent hook. The callback only marks the
  # conversation and enqueues a job: nothing is called from the web or webhook thread.
  module MessageAiHookConcern
    extend ActiveSupport::Concern

    included do
      after_create_commit :omni_ai_request_run
    end

    private

    def omni_ai_request_run
      Omni::InboundDispatcher.request!(self)
    rescue StandardError => e
      Rails.logger.error("[Omni::MessageAiHookConcern] AI run request failed for message #{id}: #{e.class}: #{e.message}")
    end
  end
end
