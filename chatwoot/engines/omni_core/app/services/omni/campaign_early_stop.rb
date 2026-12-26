# frozen_string_literal: true

module Omni
  # Pauses a campaign when its first results show a bad list: many people cannot be reached, or many
  # block the company or ask it to stop. Meta lowers the number's quality for exactly that.
  module CampaignEarlyStop
    REASON = 'many_refusals'
    MIN_RESULTS = 200
    UNREACHED_CODE = '131026'
    MAX_UNREACHED = 0.15
    # The person stopped marketing in WhatsApp.
    REFUSED_CODES = %w[131050].freeze
    MAX_REFUSED = 0.03
    # What the person did. A stop written by an admin, the API or a contact merge says nothing about the list.
    OWN_STOPS = %w[keyword button user_preferences meta_131050].freeze

    class << self
      # Store messages are single answers to an event, not a list.
      def check_all!
        Omni::Campaign.running.where("origin IS DISTINCT FROM 'store_event'").find_each do |campaign|
          check!(campaign)
        rescue StandardError => e
          Rails.logger.error("[Omni::CampaignEarlyStop] check failed campaign_id=#{campaign.id} error=#{e.class}")
        end
      end

      def check!(campaign)
        results, unreached, refused = tally(campaign)
        return if results < MIN_RESULTS

        allowed = results * MAX_REFUSED
        if unreached <= results * MAX_UNREACHED
          refused += stopped(campaign, allowed - refused)
          return if refused <= allowed
        end

        Omni::CampaignOutcomeService.pause_campaign!(
          campaign, REASON, extra_meta: { results: results, unreached: unreached, refused: refused }
        )
      end

      private

      # What Meta reported so far; what we held back ourselves says nothing about the list.
      def tally(campaign)
        rows(campaign, %w[delivered read failed])
          .where('error_code IS NULL OR error_code NOT IN (?)', Omni::CampaignCountersService::SUPPRESSED_CODES)
          .pick(Arel.sql('COUNT(*)'), counted([UNREACHED_CODE]), counted(REFUSED_CODES))
      end

      def counted(codes)
        list = codes.map { |code| "'#{code}'" }.join(', ')
        Arel.sql("COUNT(*) FILTER (WHERE status = 'failed' AND error_code IN (#{list}))")
      end

      # People who got the message and asked to stop afterwards. Looking for them among all the people of the
      # campaign is slow, so not when all the stops of the company together are still few enough.
      def stopped(campaign, enough)
        since = campaign.early_stop_from || campaign.started_at || campaign.created_at
        outs = Omni::CampaignOptOut.for_account(campaign.account_id).where(created_at: since.., source: OWN_STOPS)
        return 0 if outs.count * 2 <= enough # one may name a number and an id: two people of the list at most

        rows(campaign, %w[sent delivered read])
          .where('phone_hmac IN (?) OR bsuid_hmac IN (?)',
                 outs.where.not(phone_hmac: nil).select(:phone_hmac), outs.where.not(bsuid_hmac: nil).select(:bsuid_hmac))
          .count
      end

      def rows(campaign, statuses)
        scope = Omni::CampaignRecipient.for_account(campaign.account_id).where(campaign_id: campaign.id, status: statuses)
        return scope unless campaign.early_stop_from

        scope.where('COALESCE(sent_at, failed_at) >= ?', campaign.early_stop_from)
      end
    end
  end
end
