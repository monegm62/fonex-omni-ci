# frozen_string_literal: true

module Omni
  # Messages for store events (Off by default).
  module StoreEvents
    # A suspended company spends nothing: its store events are neither stored nor sent.
    def self.enabled?(account_id)
      return false unless Omni::CompanyStatus.active?(account_id)

      Omni::WorkspaceSetting.find_by(account_id: account_id)&.store_events_enabled == true
    end
  end
end
