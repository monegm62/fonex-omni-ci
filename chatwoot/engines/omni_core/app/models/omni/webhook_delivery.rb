# frozen_string_literal: true

module Omni
  # One event for one webhook. What was sent is kept, encrypted, only until the delivery is settled.
  class WebhookDelivery < ApplicationRecord
    self.table_name = 'omni.webhook_deliveries'

    TEST_EVENT = 'test'
    KEEP_FOR = 14.days
    # Growing pauses, together a little under a day.
    PAUSES = [30.seconds, 2.minutes, 10.minutes, 30.minutes, 1.hour, 2.hours, 4.hours, 6.hours, 10.hours].freeze
    # Older than this it is not sent any more, whatever it waited for: also a company that was suspended
    # for longer gets no burst of old events when it is active again.
    EXPIRES_AFTER = 24.hours
    PART = 5_000

    belongs_to :endpoint, class_name: 'Omni::WebhookEndpoint', foreign_key: :webhook_endpoint_id, inverse_of: :deliveries

    scope :pending, -> { where(status: 'pending') }
    # A test has no next attempt: it is sent once, by its own job.
    scope :due, -> { pending.where(next_attempt_at: ..Time.current) }
    scope :expired, -> { pending.where(created_at: ..EXPIRES_AFTER.ago) }

    def self.record!(endpoint, event, data)
      event_id = SecureRandom.uuid
      payload = { id: event_id, type: event, occurred_at: Time.current.iso8601, workspace_id: endpoint.account_id, data: data }
      create!(account_id: endpoint.account_id, endpoint: endpoint, event_id: event_id, event: event,
              payload_encrypted: Omni::SecretBox.encrypt_json(payload), next_attempt_at: event == TEST_EVENT ? nil : Time.current)
    end

    # Drops waiting deliveries with what they hold, a small part at a time.
    def self.abandon!(waiting, error)
      loop do
        now = Time.current
        ids = waiting.limit(PART).pluck(:id)
        where(id: ids).update_all(status: 'failed', error: error, payload_encrypted: nil, next_attempt_at: nil,
                                  settled_at: now, updated_at: now)
        break if ids.size < PART
      end
    end

    def body
      Omni::SecretBox.decrypt_string(payload_encrypted)
    end

    def expires_at
      created_at + EXPIRES_AFTER
    end

    def expired?
      expires_at.past?
    end

    # The end of it: from here on the row is only the log. One statement, as it runs for every event.
    def settle!(state, **result)
      now = Time.current
      update_columns(status: state, payload_encrypted: nil, next_attempt_at: nil, settled_at: now, updated_at: now, **result)
    end
  end
end
