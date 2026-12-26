# frozen_string_literal: true

module Omni
  # Meta sends the first messages of a new sender, keeps the rest, and drops them (135000) when people react
  # badly. Nothing more leaves from that business account for a day, and the admins hear of it once.
  module PortfolioPacing
    REASON = 'portfolio_pacing'

    def self.hold!(channel_config)
      # One row to lock for all numbers of the account, so reports that arrive together raise one alert.
      config = Omni::CampaignSendGate.same_business_account(channel_config).min_by(&:id)
      config.with_lock do
        known = config.restriction_reason == REASON && config.restricted_until.future?
        Omni::CampaignSendGate.restrict!(config, REASON)
        next if known || config.reload.restriction_reason != REASON

        Omni::AuditLog.record!(
          action: 'whatsapp.account_restricted', account_id: config.account_id,
          target_type: 'Omni::ChannelConfig', target_id: config.id,
          metadata: { channel: config.inbox.name, restriction: REASON }
        )
      end
      nil
    end
  end
end
