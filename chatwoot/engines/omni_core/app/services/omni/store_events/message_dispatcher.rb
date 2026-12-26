# frozen_string_literal: true

module Omni
  module StoreEvents
    # Sends one store message. Every sending rule is the campaign dispatcher's; only what it takes differs:
    # one recipient, and no place in the slots and the line that marketing campaigns share.
    class MessageDispatcher < Omni::CampaignDispatcher
      def initialize(recipient_id, adapter: nil, clock: nil)
        @recipient_id = recipient_id
        super(Omni::CampaignRecipient.where(id: recipient_id).pick(:campaign_id), adapter: adapter, clock: clock)
        @lock = @slot = Omni::CampaignDispatchSlot::Unshared
      end

      def call
        outcome = ActiveRecord::Base.uncached { send_batch }
        try_later
        outcome
      end

      private

      def claimable = Omni::CampaignRecipient.where(id: @recipient_id)

      def ready_rows? = false

      # Held back by the pace, a retry or quiet hours: the same message again. A paused campaign is the watchdog's.
      def try_later
        row = claimable.where(status: 'pending').where(campaign_id: Omni::Campaign.running.where(id: @campaign_id).select(:id))
        return unless row.exists?

        due = [row.pick(:next_attempt_at), Time.current + 1 + rand(3)].compact.max
        free = quiet_hours ? quiet_hours.over_at(due) : due
        return if free > due && !hold(due, free)

        Omni::StoreMessageJob.set(wait_until: free).perform_later(@recipient_id)
      end

      # false: it is held until that moment already, and its job is there.
      def hold(from, till)
        event = Omni::StoreEvent.find_by(recipient_id: @recipient_id)
        event.nil? || event.hold!(from, till)
      end
    end
  end
end
