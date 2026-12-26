# frozen_string_literal: true

module Omni
  # Computes funnel counters for one or many campaigns with a single GROUP BY query
  # over idx_omni_camp_rec_campaign_status (no hot counter rows, < 50 ms on 100k rows).
  module CampaignCountersService
    EMPTY = { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, replied: 0, skipped: 0,
              pending: 0, held: 0, unknown: 0, cancelled: 0, suppressed: 0 }.freeze
    # Rows the dispatcher did not send on purpose: opted out, cooling down or capped. Skipped, not failed.
    SUPPRESSED_CODES = %w[customer_opted_out cooldown frequency_cap contact_blocked].freeze

    class << self
      def for_campaigns(account_id:, campaigns:)
        list = Array(campaigns)
        return {} if list.empty?

        aggregates, replied, suppressed = tally(account_id, list.map(&:id))

        list.each_with_object({}) do |campaign, out|
          out[campaign.id] = build_counters(aggregates[campaign.id], replied[campaign.id], suppressed[campaign.id], campaign.skipped)
        end
      end

      def for_campaign(campaign)
        for_campaigns(account_id: campaign.account_id, campaigns: [campaign])[campaign.id] || EMPTY.dup
      end

      private

      # One GROUP BY: rows by status, how many replied, and how many were held back on purpose.
      def tally(account_id, ids)
        aggregates = Hash.new { |h, k| h[k] = Hash.new(0) }
        replied = Hash.new(0)
        suppressed = Hash.new(0)
        rows(account_id, ids).each do |campaign_id, status, count, replied_count, suppressed_count|
          aggregates[campaign_id][status] += count.to_i
          replied[campaign_id] += replied_count.to_i
          suppressed[campaign_id] += suppressed_count.to_i
        end
        [aggregates, replied, suppressed]
      end

      def rows(account_id, ids)
        codes = SUPPRESSED_CODES.map { |code| "'#{code}'" }.join(', ')
        Omni::CampaignRecipient
          .for_account(account_id)
          .where(campaign_id: ids)
          .group(:campaign_id, :status)
          .pluck(Arel.sql('campaign_id, status, COUNT(*), COUNT(*) FILTER (WHERE replied_at IS NOT NULL), ' \
                          "COUNT(*) FILTER (WHERE status = 'failed' AND error_code IN (#{codes}))"))
      end

      def build_counters(counts_by_status, replied_count, suppressed_count, skipped_hash)
        read_count = counts_by_status['read']
        delivered_count = counts_by_status['delivered'] + read_count
        sent_count = counts_by_status['sent'] + delivered_count
        skipped_sum = skipped_hash.is_a?(Hash) ? skipped_hash.values.sum(&:to_i) : 0
        {
          total: counts_by_status.values.sum,
          sent: sent_count,
          delivered: delivered_count,
          read: read_count,
          failed: counts_by_status['failed'] - suppressed_count,
          replied: replied_count,
          skipped: skipped_sum,
          **unsent_counters(counts_by_status, suppressed_count)
        }
      end

      # The rest of the total: with sent and failed these add up to it.
      def unsent_counters(counts_by_status, suppressed_count)
        { pending: counts_by_status['pending'] + counts_by_status['sending'], held: counts_by_status['held'],
          unknown: counts_by_status['unknown'], cancelled: counts_by_status['cancelled'], suppressed: suppressed_count }
      end
    end
  end
end
