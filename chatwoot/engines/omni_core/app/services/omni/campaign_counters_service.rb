# frozen_string_literal: true

module Omni
  # Computes funnel counters for one or many campaigns with a single GROUP BY query
  # over idx_omni_camp_rec_campaign_status (no hot counter rows, < 50 ms on 100k rows).
  module CampaignCountersService
    EMPTY = { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, replied: 0, skipped: 0 }.freeze

    class << self
      def for_campaigns(account_id:, campaigns:)
        list = Array(campaigns)
        return {} if list.empty?

        ids = list.map(&:id)
        aggregates = Hash.new { |h, k| h[k] = Hash.new(0) }
        replied = Hash.new(0)

        rows = Omni::CampaignRecipient
               .for_account(account_id)
               .where(campaign_id: ids)
               .group(:campaign_id, :status)
               .pluck(Arel.sql('campaign_id, status, COUNT(*), COUNT(*) FILTER (WHERE replied_at IS NOT NULL)'))

        rows.each do |campaign_id, status, count, replied_count|
          aggregates[campaign_id][status] += count.to_i
          replied[campaign_id] += replied_count.to_i
        end

        list.each_with_object({}) do |campaign, out|
          out[campaign.id] = build_counters(aggregates[campaign.id], replied[campaign.id], campaign.skipped)
        end
      end

      def for_campaign(campaign)
        for_campaigns(account_id: campaign.account_id, campaigns: [campaign])[campaign.id] || EMPTY.dup
      end

      private

      def build_counters(counts_by_status, replied_count, skipped_hash)
        read_count = counts_by_status['read']
        delivered_count = counts_by_status['delivered'] + read_count
        sent_count = counts_by_status['sent'] + delivered_count
        skipped_sum = skipped_hash.is_a?(Hash) ? skipped_hash.values.sum(&:to_i) : 0
        {
          total: counts_by_status.values.sum,
          sent: sent_count,
          delivered: delivered_count,
          read: read_count,
          failed: counts_by_status['failed'],
          replied: replied_count,
          skipped: skipped_sum
        }
      end
    end
  end
end
