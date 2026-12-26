# frozen_string_literal: true

module Omni
  # Broadcasts Realtime Monitor snapshots/signals on scoped ActionCable streams and
  # pushes immediate presence updates to an agent's own RoomChannel stream (🟠 5).
  class MonitorBroadcaster
    class << self
      def full_stream(account_id)
        "omni:monitor:#{account_id}:full"
      end

      def signals_stream(account_id)
        "omni:monitor:#{account_id}:signals"
      end

      # Legacy helper retained for Phase 2 queue/agent events — broadcasts on :full stream.
      def broadcast(account_id:, event:, payload: {})
        broadcast_full(account_id: account_id, event: event, payload: payload)
      end

      def broadcast_full(account_id:, event:, payload: {})
        publish_to_stream(full_stream(account_id), account_id: account_id, event: event, payload: payload)
      end

      def broadcast_signal(account_id:, event:, payload: {})
        publish_to_stream(signals_stream(account_id), account_id: account_id, event: event, payload: payload)
      end

      # Immediate agent-session push via Chatwoot RoomChannel user pubsub_token (🟠 5).
      def broadcast_agent_state_to_user(user:, account_id:, payload:)
        return if user&.pubsub_token.blank? || !defined?(::ActionCable)

        message = { event: 'omni.agent_state.changed', data: payload.merge(account_id: account_id) }
        streams = [user.pubsub_token, ::RoomChannel.own_state_stream(user.pubsub_token)]
        streams.each { |stream| ::ActionCable.server.broadcast(stream, message) }
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorBroadcaster] Failed user push for user #{user&.id}: #{e.message}")
      end

      private

      def publish_to_stream(stream_name, account_id:, event:, payload:)
        return if account_id.blank? || !defined?(::ActionCable)

        ::ActionCable.server.broadcast(
          stream_name,
          {
            event: event.to_s,
            payload: payload,
            emitted_at: Time.current.iso8601
          }
        )
      rescue StandardError => e
        Rails.logger.warn("[Omni::MonitorBroadcaster] Failed to broadcast #{event}: #{e.message}")
      end
    end
  end
end
