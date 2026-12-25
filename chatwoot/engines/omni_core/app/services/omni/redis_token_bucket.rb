# frozen_string_literal: true

module Omni
  # Atomic Redis token bucket using WATCH/MULTI (compatible with real Redis,
  # Redis::Namespace, and MockRedis in specs) with an injectable clock (zero real
  # sleeping in tests) and exponential backoff (2s, x2, max 60s) for Meta rate errors.
  class RedisTokenBucket
    TTL_SECONDS = 300
    MAX_BACKOFF = 60.0
    BASE_BACKOFF = 2.0
    MAX_CAS_RETRIES = 10
    # Guards against IEEE 754 subtraction drift (e.g. 0.999999999999 < 1.0) under unit capacity.
    TOKEN_EPS = 1e-6

    def initialize(key:, rate:, capacity: nil, clock: nil)
      @key = key
      @rate = [rate.to_f, 1.0].max
      @capacity = (capacity || @rate).to_f
      @clock = clock || -> { Process.clock_gettime(Process::CLOCK_REALTIME) }
    end

    # Returns [allowed, wait_seconds].
    def take!
      now = @clock.call.to_f
      MAX_CAS_RETRIES.times do
        outcome = attempt_take(now)
        return outcome unless outcome.nil?
      end
      [false, 1.0 / @rate]
    end

    def backoff!
      now = @clock.call.to_f
      delay = nil
      ::Redis::Alfred.with do |conn|
        step = conn.hget(@key, 'backoff_step').to_i
        delay = [BASE_BACKOFF * (2**step), MAX_BACKOFF].min
        conn.hset(@key, 'backoff_until', (now + delay).to_s)
        conn.hset(@key, 'backoff_step', (step + 1).to_s)
        conn.expire(@key, TTL_SECONDS)
      end
      delay
    end

    def reset_backoff!
      ::Redis::Alfred.with do |conn|
        conn.hdel(@key, 'backoff_until', 'backoff_step')
      end
    end

    private

    def attempt_take(now)
      outcome = nil
      ::Redis::Alfred.with do |conn|
        conn.watch(@key) do
          outcome = evaluate_and_commit(conn, now)
        end
      end
      outcome
    end

    def evaluate_and_commit(conn, now)
      raw_tokens, raw_ts, raw_backoff = conn.hmget(@key, 'tokens', 'ts', 'backoff_until')
      backoff_until = raw_backoff.to_f
      if now < backoff_until
        conn.unwatch
        return [false, backoff_until - now]
      end

      tokens = compute_tokens(raw_tokens, raw_ts, now)
      allowed = tokens + TOKEN_EPS >= 1.0
      next_tokens = allowed ? [tokens - 1.0, 0.0].max : tokens
      wait_sec = allowed ? 0.0 : [1.0 - next_tokens, 0.0].max / @rate

      committed = conn.multi do |tx|
        tx.hset(@key, 'tokens', next_tokens.to_s)
        tx.hset(@key, 'ts', now.to_s)
        tx.expire(@key, TTL_SECONDS)
      end
      committed.nil? ? nil : [allowed, wait_sec]
    end

    def compute_tokens(raw_tokens, raw_ts, now)
      # A new bucket holds one token: a full one plus the refill would send twice the rate at the start.
      return [1.0, @capacity].min if raw_tokens.nil? || raw_ts.nil?

      elapsed = [now - raw_ts.to_f, 0.0].max
      [@capacity, raw_tokens.to_f + (elapsed * @rate)].min
    end
  end
end
