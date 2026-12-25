# frozen_string_literal: true

module Omni
  # Drops what still waits for a webhook that was paused, removed or switched off.
  class WebhookAbandonJob < ApplicationJob
    queue_as :monitors_live

    def perform(endpoint_id, error)
      # Only what waited when the webhook stopped: it may be on again before this job is done.
      waiting = Omni::WebhookDelivery.pending.where(webhook_endpoint_id: endpoint_id, created_at: ..Time.current)
      Omni::WebhookDelivery.abandon!(waiting, error)
    end
  end
end
