# frozen_string_literal: true

module Omni
  # Every minute: wakes the companies whose webhooks have something due (also after a worker died), pauses
  # a webhook whose receiver failed for a day or cannot keep up, and deletes the old log and the used
  # Idempotency-Keys in small parts.
  class PublicApiSweepJob < ApplicationJob
    queue_as :monitors_live

    PART = 5_000
    # Parts in one run: 100,000 rows a minute, about ten times the average of 10 million events a day.
    MAX_PARTS = 20

    def perform
      let_closed_companies_rest
      pause_webhooks
      Omni::WebhookEndpoint.sendable.with_due.distinct.pluck(:account_id).each { |id| Omni::WebhookDeliveryJob.wake(id) }

      delete_old(Omni::WebhookDelivery, Omni::WebhookDelivery::KEEP_FOR.ago)
      delete_old(Omni::ApiRequest, Omni::ApiRequest::KEEP_FOR.ago)
      delete_removed_webhooks
    end

    private

    # A company that is not active: nothing is sent, but what waits is kept for its day, in case it was a
    # mistake. After that day it is dropped with its text. Failures from before do not count when it is back.
    def let_closed_companies_rest
      Omni::WebhookEndpoint.kept.where.not(account_id: ::Account.active.select(:id)).find_each do |endpoint|
        Omni::WebhookDelivery.abandon!(endpoint.deliveries.expired, 'expired')
        endpoint.forget_failures! if endpoint.failures_in_a_row.positive?
      end
    end

    def pause_webhooks
      Omni::WebhookEndpoint.active.where(failing_since: ..1.day.ago).find_each { |endpoint| Omni::WebhookAlert.pause!(endpoint, 'failing') }

      # A receiver that is too slow for the company must not fill the disk: counting stops at the limit.
      limit = ENV.fetch('OMNI_WEBHOOK_MAX_WAITING', 200_000).to_i
      Omni::WebhookEndpoint.active.find_each do |endpoint|
        Omni::WebhookAlert.pause!(endpoint, 'overrun') if endpoint.deliveries.pending.offset(limit).limit(1).any?
      end
    end

    # Ids grow with time, so the oldest rows are the first ones: no index on created_at, and the walk stops
    # at the first part that is young.
    def delete_old(model, cutoff)
      MAX_PARTS.times do
        old = model.order(:id).limit(PART).pluck(:id, :created_at).select { |_, created_at| created_at < cutoff }.map(&:first)
        model.where(id: old).delete_all
        break if old.size < PART
      end
    end

    def delete_removed_webhooks
      Omni::WebhookEndpoint.where.not(removed_at: nil).find_each do |endpoint|
        emptied = MAX_PARTS.times.any? do
          Omni::WebhookDelivery.where(id: endpoint.deliveries.order(:id).limit(PART).pluck(:id)).delete_all.zero?
        end
        endpoint.destroy! if emptied
      end
    end
  end
end
