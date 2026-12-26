# frozen_string_literal: true

module Omni
  # The time to decide a held tool call is over: asks omni-ai once more, which hands the conversation to a
  # person when nobody decided. When somebody did, there is nothing left to answer and nothing is posted.
  class AiApprovalTimeoutJob < ApplicationJob
    queue_as :omni_ai

    def perform(account_id, conversation_id)
      Omni::AiRunLock.new(conversation_id).mark_pending!
      Omni::AiReplyJob.perform_now(account_id, conversation_id)
    end
  end
end
