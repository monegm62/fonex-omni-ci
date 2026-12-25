# frozen_string_literal: true

module Omni
  # Phase 11 B3: records last customer inbound message timestamp per channel
  # without slowing down message receipt (in-process 60s throttle + single
  # direct SQL UPDATE with zero AR callbacks or extra SELECTs).
  module MessageChannelHealthConcern
    extend ActiveSupport::Concern

    THROTTLE_SECONDS = 60

    @throttle_mutex = Mutex.new
    @last_touched = {}

    def self.should_touch?(inbox_id, now)
      @throttle_mutex.synchronize do
        prev = @last_touched[inbox_id]
        return false if prev && (now - prev) < THROTTLE_SECONDS

        @last_touched[inbox_id] = now
        true
      end
    end

    def self.reset_throttle!
      @throttle_mutex.synchronize { @last_touched.clear }
    end

    included do
      after_commit :touch_channel_last_inbound, on: :create
    end

    private

    def touch_channel_last_inbound
      return unless incoming? && inbox_id.present?

      now = Time.current
      return unless Omni::MessageChannelHealthConcern.should_touch?(inbox_id, now)

      Omni::ChannelConfig
        .where(inbox_id: inbox_id)
        .update_all([
                      'last_inbound_at = ?, ' \
                      "health_status = CASE WHEN health_status = 'silent' THEN 'ok' ELSE health_status END, " \
                      "health_alerted_status = CASE WHEN health_status = 'silent' THEN NULL ELSE health_alerted_status END",
                      now
                    ])
    rescue StandardError
      # Never block or fail message ingestion.
      nil
    end
  end
end
