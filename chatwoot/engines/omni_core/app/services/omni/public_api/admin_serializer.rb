# frozen_string_literal: true

module Omni
  module PublicApi
    # Keys and webhooks as an Admin's page shows them: never a hash, never a secret.
    module AdminSerializer
      module_function

      def key(record, creators = {})
        {
          id: record.id, name: record.name, prefix: record.key_prefix, permissions: record.permissions,
          allowed_ranges: record.allowed_ranges, expires_at: record.expires_at&.iso8601,
          revoked_at: record.revoked_at&.iso8601, live: record.live?,
          last_used_at: record.last_used_at&.iso8601, last_used_ip: record.last_used_ip,
          created_at: record.created_at.iso8601, created_by: creators[record.created_by_user_id]
        }
      end

      def webhook(record)
        {
          id: record.id, url: record.url, events: record.events, paused: record.paused_at.present?, pause_reason: record.pause_reason,
          failing: record.failures_in_a_row.positive?, created_at: record.created_at.iso8601
        }
      end

      def delivery(record)
        {
          id: record.id, event_id: record.event_id, event: record.event, status: record.status, attempts: record.attempts,
          response_status: record.response_status, error: record.error, created_at: record.created_at.iso8601,
          next_attempt_at: (record.next_attempt_at&.iso8601 if record.status == 'pending')
        }
      end
    end
  end
end
