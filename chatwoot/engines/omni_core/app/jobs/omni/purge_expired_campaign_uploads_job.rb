# frozen_string_literal: true

module Omni
  # Hourly cleanup of expired encrypted campaign audience uploads (24h TTL).
  # Intentionally leaves omni.marketing_consents and omni.campaign_opt_outs intact.
  class PurgeExpiredCampaignUploadsJob < ApplicationJob
    queue_as :monitors_live

    def perform
      deleted = 0
      Omni::CampaignAudienceUpload.expired.in_batches(of: 1000) do |batch|
        deleted += batch.delete_all
      end
      deleted
    end
  end
end
