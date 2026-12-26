# frozen_string_literal: true

module Omni
  # Daily retention purge (Law 151/2020): clears encrypted_variables and phone_e164
  # on finished campaigns older than campaign_retention_days while keeping phone_hmac,
  # statuses, timestamps, opt-outs, marketing consents, and cooldowns intact.
  class CampaignRetentionJob < ApplicationJob
    queue_as :campaigns

    FINAL_STATUSES = %w[completed cancelled failed].freeze

    def perform
      now = Time.current
      ::Account.find_each { |account| purge_account!(account.id, now) }
      Omni::MarketingSend.where(created_at: ...(now - Omni::MarketingSend::KEEP)).in_batches(of: 5000).delete_all
    end

    private

    def purge_account!(account_id, now)
      setting = Omni::WorkspaceSetting.find_by(account_id: account_id)
      days = setting ? setting.resolved_campaign_settings[:retention_days] : Omni::WorkspaceSetting::DEFAULT_CAMPAIGN_RETENTION_DAYS
      cutoff = now - days.days

      scope = Omni::Campaign.for_account(account_id)
                            .where(status: FINAL_STATUSES, data_purged_at: nil)
                            .where('COALESCE(completed_at, cancelled_at, updated_at) <= ?', cutoff)

      scope.find_each { |camp| purge_campaign!(camp, now, days) }
    end

    def purge_campaign!(campaign, now, retention_days)
      cleared = Omni::CampaignRecipient
                .for_account(campaign.account_id)
                .where(campaign_id: campaign.id)
                .where('encrypted_variables IS NOT NULL OR phone_e164 IS NOT NULL')
                .update_all(encrypted_variables: nil, phone_e164: nil, updated_at: now)
      campaign.update_columns(data_purged_at: now, updated_at: now)
      Omni::AuditLog.record!(
        action: 'campaign.retention_purged', account_id: campaign.account_id,
        target_type: 'Omni::Campaign', target_id: campaign.id,
        metadata: { cleared_recipients: cleared, retention_days: retention_days }
      )
    end
  end
end
