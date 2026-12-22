# frozen_string_literal: true

module Omni
  # One AI run per conversation at a time (Phase 7 S6).
  #
  # Each incoming message stores a fresh pending token. The job holding the
  # lock reads the token, runs, and clears only that token afterwards: a
  # message that arrived during the run left a newer token, so the job runs
  # again, and a worker that dies mid-run leaves its token for the next job.
  # The holder renews the lock before every run; a lock that expired anyway
  # (stalled worker) can be taken over, and the old holder can neither renew
  # nor release it.
  class AiRunLock
    # Longer than omni-ai's reply timeout, so a live run never loses its lock.
    LOCK_TTL = 180
    PENDING_TTL = 600
    # How often a job that found the lock taken checks again (see Omni::AiReplyJob).
    RECHECK_WAIT = 20

    attr_reader :lock_key

    # namespace: Omni::InboundDispatchJob takes its own lock per conversation the same way.
    def initialize(conversation_id, namespace: 'ai_run')
      @lock_key = "omni:#{namespace}:lock:#{conversation_id}"
      @pending_key = "omni:#{namespace}:pending:#{conversation_id}"
      @recheck_key = "omni:#{namespace}:recheck:#{conversation_id}"
      @token = SecureRandom.hex(12)
    end

    def mark_pending!
      ::Redis::Alfred.set(@pending_key, SecureRandom.hex(12), ex: PENDING_TTL)
    end

    def pending_token
      ::Redis::Alfred.get(@pending_key)
    end

    def pending?
      ::Redis::Alfred.exists?(@pending_key)
    end

    def clear_pending!(token)
      ::Redis::Alfred.delete_if_equals(@pending_key, token)
    end

    def acquire
      ::Redis::Alfred.set(@lock_key, @token, nx: true, ex: LOCK_TTL) ? true : false
    end

    # Extends the lock only while this instance still owns it.
    def renew!
      result = ::Redis::Alfred.with do |conn|
        conn.watch(@lock_key) do
          next conn.unwatch && nil unless conn.get(@lock_key) == @token

          conn.multi { |transaction| transaction.expire(@lock_key, LOCK_TTL) }
        end
      end
      result.present?
    end

    def release
      ::Redis::Alfred.delete_if_equals(@lock_key, @token)
    end

    # True for the first caller in each RECHECK_WAIT window.
    def claim_recheck!
      ::Redis::Alfred.set(@recheck_key, '1', nx: true, ex: RECHECK_WAIT) ? true : false
    end
  end
end
