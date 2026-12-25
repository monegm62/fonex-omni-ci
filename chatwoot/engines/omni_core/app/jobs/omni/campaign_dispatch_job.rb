# frozen_string_literal: true

module Omni
  # Dispatches a single campaign on the `campaigns` queue. Arguments contain only
  # the integer campaign_id (no phone numbers, variables, or tokens).
  class CampaignDispatchJob < ApplicationJob
    # Store messages go below customers' own messages.
    queue_as do
      Omni::Campaign.where(id: arguments.first).pick(:origin) == 'store_event' ? :store_events : :campaigns
    end

    # The job that follows this one, marked so the watchdog does not start a second chain beside it.
    def self.follow(campaign_id, wait: 0)
      ::Redis::Alfred.set(queued_key(campaign_id), 1, ex: wait.ceil + 60)
      wait.positive? ? set(wait: wait.ceil.seconds).perform_later(campaign_id) : perform_later(campaign_id)
    end

    def self.queued?(campaign_id)
      ::Redis::Alfred.exists?(queued_key(campaign_id))
    end

    def self.queued_key(campaign_id)
      "omni:campaign:#{campaign_id}:queued"
    end

    def perform(campaign_id)
      ::Redis::Alfred.delete(self.class.queued_key(campaign_id))
      Omni::CampaignDispatcher.new(campaign_id).call
    end
  end
end
