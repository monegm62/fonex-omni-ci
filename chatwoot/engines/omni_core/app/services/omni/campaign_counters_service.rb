# frozen_string_literal: true

module Omni
  # Computes funnel counters for one or many campaigns with one statement over indexes (no hot counter rows,
  # < 50 ms on 100k rows). A million rows take over 100 ms, and every open page asks each five seconds: the
  # numbers of a big campaign are kept for a moment.
  module CampaignCountersService
    EMPTY = { total: 0, sent: 0, delivered: 0, read: 0, failed: 0, replied: 0, skipped: 0,
              pending: 0, held: 0, unknown: 0, cancelled: 0, suppressed: 0 }.freeze
    # Rows the dispatcher did not send on purpose: opted out, cooling down or capped. Skipped, not failed.
    SUPPRESSED_CODES = %w[customer_opted_out cooldown frequency_cap contact_blocked].freeze

    BIG = 20_000
    KEEP = 20.seconds
    # Reports come for days after the last message. Later a read one may still come, so once a day is counted again.
    SETTLED_AFTER = 7.days
    KEEP_SETTLED = 1.day

    class << self
      def for_campaigns(account_id:, campaigns:)
        list = Array(campaigns)
        return {} if list.empty?

        tallies = tallies_of(account_id, list)
        list.to_h { |campaign| [campaign.id, build_counters(tallies[campaign.id], campaign.skipped)] }
      end

      def for_campaign(campaign)
        for_campaigns(account_id: campaign.account_id, campaigns: [campaign])[campaign.id] || EMPTY.dup
      end

      # How many people, or how many in one state.
      def count(campaign, status: nil)
        by_status = tallies_of(campaign.account_id, [campaign])[campaign.id]['by_status']
        status ? by_status[status].to_i : by_status.values.sum
      end

      # Another number of a big campaign, kept as long as its counters. It must survive JSON.
      def keep(campaign, name)
        return yield if count(campaign) < BIG

        read([campaign], name)[campaign.id] || yield.tap { |value| write(campaign, name, value) }
      end

      # The state is part of it: a campaign that ends or stops shows its new numbers at once.
      def kept_key(campaign, name) = "omni:campaign:#{campaign.id}:#{campaign.status}:#{name}"

      private

      def tallies_of(account_id, list)
        kept = read(list, 'tally')
        missing = list.reject { |campaign| kept.key?(campaign.id) }
        return kept if missing.empty?

        fresh = tally(account_id, missing.map(&:id))
        missing.each { |campaign| write(campaign, 'tally', fresh[campaign.id]) if fresh[campaign.id]['by_status'].values.sum >= BIG }
        kept.merge(fresh)
      end

      def read(list, name)
        values = ::Redis::Alfred.with { |conn| conn.mget(*list.map { |campaign| kept_key(campaign, name) }) }
        list.map(&:id).zip(values).to_h.compact.transform_values { |value| JSON.parse(value) }
      end

      def write(campaign, name, value)
        ended = campaign.completed_at || campaign.cancelled_at
        settled = %w[completed cancelled].include?(campaign.status) && ended&.before?(SETTLED_AFTER.ago)
        ::Redis::Alfred.set(kept_key(campaign, name), value.to_json, ex: settled ? KEEP_SETTLED : KEEP)
      end

      def tally(account_id, ids)
        out = ids.index_with { { 'by_status' => {}, 'replied' => 0, 'suppressed' => 0 } }
        rows(account_id, ids).each do |kind, campaign_id, status, count|
          kind == 'by_status' ? out[campaign_id][kind][status] = count.to_i : out[campaign_id][kind] = count.to_i
        end
        out
      end

      # One statement of three counts, each read from an index of its own. Looking at each person for a reply and
      # for a reason as well took three times as long.
      def rows(account_id, ids)
        # The company is checked once for each campaign, not for each of its people.
        own = Omni::Campaign.for_account(account_id).where(id: ids).pluck(:id)
        people = Omni::CampaignRecipient.where(campaign_id: own).group(:campaign_id)
        counts = [
          people.group(:status).select("'by_status' AS kind, campaign_id, status, COUNT(*)"),
          people.where.not(replied_at: nil).select("'replied', campaign_id, NULL, COUNT(*)"),
          people.where(status: 'failed', error_code: SUPPRESSED_CODES).select("'suppressed', campaign_id, NULL, COUNT(*)")
        ]
        Omni::CampaignRecipient.connection.select_rows(counts.map(&:to_sql).join(' UNION ALL '))
      end

      def build_counters(tally, skipped_hash)
        counts_by_status = Hash.new(0).merge(tally['by_status'])
        suppressed_count = tally['suppressed']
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
          replied: tally['replied'],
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
