# frozen_string_literal: true

module Omni
  # The product paused a webhook by itself: the Admins see it in the bell (Omni::AuditLog::ALERTS).
  module WebhookAlert
    module_function

    def pause!(endpoint, reason)
      endpoint.pause!(reason)
      Omni::AuditLog.record!(
        action: 'webhook.paused', account_id: endpoint.account_id, target_type: 'Omni::WebhookEndpoint', target_id: endpoint.id,
        metadata: { host: endpoint.host, reason: reason }
      )
    end
  end
end
