# frozen_string_literal: true

module Omni
  # Runs on workers of its own (the capsule in config/sidekiq.yml), so a slow receiver never holds the
  # ones that bring messages in and send them out.
  class WebhookDeliveryJob < ApplicationJob
    queue_as :omni_webhooks

    WAKING_TTL = 60

    # At most one waiting job for each company, however many events arrive.
    def self.wake(account_id)
      perform_later(account_id) if ::Redis::Alfred.set(waking_key(account_id), '1', nx: true, ex: WAKING_TTL)
    end

    def self.waking_key(account_id)
      "omni:webhook:waking:#{account_id}"
    end

    # test_id: the delivery of "Send test event".
    def perform(account_id, test_id = nil)
      if test_id
        delivery = Omni::WebhookDelivery.pending.find_by(id: test_id, account_id: account_id)
        return delivery && Omni::WebhookRun.new(account_id).test(delivery)
      end

      # Before the rows are read: an event stored from now on asks for a job of its own.
      ::Redis::Alfred.delete(self.class.waking_key(account_id))
      self.class.wake(account_id) if Omni::WebhookRun.new(account_id).call
    end
  end
end
