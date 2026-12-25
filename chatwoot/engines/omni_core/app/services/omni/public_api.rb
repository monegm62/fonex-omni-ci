# frozen_string_literal: true

module Omni
  # The public API and the outgoing webhooks: one workspace switch, Off by default.
  module PublicApi
    module_function

    # The workspaces it is open for: the switch is On and the company is active. A company that is suspended
    # or closed is, for keys and webhooks, as if the switch were Off.
    def open_settings
      Omni::WorkspaceSetting.where(public_api_enabled: true, account_id: ::Account.active.select(:id))
    end

    def enabled_anywhere?
      open_settings.exists?
    end

    def switch!(setting, enabled)
      setting.update!(public_api_enabled: enabled)
      return if enabled

      # Nothing more is sent from this moment (Omni::WebhookEndpoint.sendable); what waited is dropped.
      Omni::WebhookEndpoint.for_account(setting.account_id).pluck(:id).each do |id|
        Omni::WebhookAbandonJob.perform_later(id, 'switched_off')
      end
    end
  end
end
