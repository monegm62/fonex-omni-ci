# frozen_string_literal: true

module Omni
  # Runs the inbox's AI Agent on a conversation (Phase 7 S6), one run per
  # conversation at a time (Omni::AiRunLock). A message that arrives during a
  # run is answered by one more run right after it.
  class AiReplyJob < ApplicationJob
    queue_as :omni_ai

    def perform(account_id, conversation_id)
      return unless Omni::AiChannelRuntime.enabled?

      account = ::Account.find_by(id: account_id)
      conversation = ::Conversation.find_by(id: conversation_id, account_id: account_id)
      return unless account && Omni::CompanyStatus.active?(account.id) && conversation

      lock = Omni::AiRunLock.new(conversation.id)
      loop do
        return recheck_later(lock, account_id, conversation_id) unless lock.acquire

        begin
          run_pending(lock, account, conversation)
        ensure
          lock.release
        end
        # A message marked pending between our last check and the release.
        return unless lock.pending?
      end
    end

    private

    def run_pending(lock, account, conversation)
      while (token = lock.pending_token)
        # Lost the lock (it expired while this worker stalled): the new holder runs instead.
        return unless lock.renew!

        Omni::AiReplyRunner.new(account: account, conversation: conversation).run
        lock.clear_pending!(token)
      end
    end

    # Another job holds the lock and normally answers the pending message itself;
    # this check covers a holder that died. The pending mark's TTL bounds it.
    def recheck_later(lock, account_id, conversation_id)
      return unless lock.pending? && lock.claim_recheck!

      self.class.set(wait: Omni::AiRunLock::RECHECK_WAIT.seconds).perform_later(account_id, conversation_id)
    end
  end
end
