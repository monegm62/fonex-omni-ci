# frozen_string_literal: true

module Omni
  # Every five minutes; it works only at night, for less than five minutes, and never two at once.
  class MessageCleanupJob < ApplicationJob
    queue_as :housekeeping

    HOURS = (1..5)
    ROUND = 4.minutes
    LOCK = 'omni:message_cleanup'
    # Longer than a round with its last page. After a crash the next one waits this long.
    LOCK_TTL = 15.minutes.to_i

    def perform
      now = Time.current.in_time_zone(Omni::WorkingHours.default_timezone)
      return unless HOURS.cover?(now.hour)
      # The cron queue is above customers' messages; deleting belongs below them.
      return self.class.perform_later if queue_name.to_s != 'housekeeping'

      token = SecureRandom.hex(12)
      return unless ::Redis::Alfred.set(LOCK, token, nx: true, ex: LOCK_TTL)

      begin
        Omni::MessageCleanup.new(night: now.to_date, stop_at: now + ROUND).call
      ensure
        ::Redis::Alfred.delete_if_equals(LOCK, token)
      end
    end
  end
end
