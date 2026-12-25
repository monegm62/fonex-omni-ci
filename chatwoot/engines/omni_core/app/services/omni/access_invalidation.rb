# frozen_string_literal: true

module Omni
  # Instant access invalidation when a member's role changes or they are removed
  # (Phase 11 P11.1, design §8). Publishes `{account_id, user_id, reason, at}` on
  # Redis pub/sub channel `omni:access:invalidate` so sibling services (omni-ai,
  # omni-flows, omni-voice) can drop cached workspace-access decisions within 1 s,
  # and notifies the user's workspace-scoped MonitorChannel stream so an open tab
  # revalidates and drops access immediately instead of waiting 60 s.
  #
  # Always call AFTER the database transaction commits so a rollback publishes nothing.
  module AccessInvalidation
    CHANNEL = 'omni:access:invalidate'

    module_function

    def monitor_user_stream(account_id, user_id)
      "omni_monitor_account_#{account_id}_user_#{user_id}"
    end

    def publish!(account_id:, user_id:, reason:)
      payload = {
        account_id: account_id.to_i,
        user_id: user_id.to_i,
        reason: reason.to_s,
        at: Time.current.iso8601
      }
      publish_redis!(payload)
      broadcast_monitor!(account_id, user_id, payload)
      payload
    end

    def publish_redis!(payload)
      return unless defined?(::Redis::Alfred) && ::Redis::Alfred.respond_to?(:with)

      ::Redis::Alfred.with { |conn| conn.publish(CHANNEL, payload.to_json) }
    rescue StandardError => e
      Rails.logger.warn("[Omni::AccessInvalidation] redis publish failed: #{e.class}: #{e.message}")
    end

    def broadcast_monitor!(account_id, user_id, payload)
      ActionCable.server.broadcast(monitor_user_stream(account_id, user_id), { event: 'access.invalidated', data: payload })
    rescue StandardError => e
      Rails.logger.warn("[Omni::AccessInvalidation] monitor broadcast failed: #{e.class}: #{e.message}")
    end
  end
end
