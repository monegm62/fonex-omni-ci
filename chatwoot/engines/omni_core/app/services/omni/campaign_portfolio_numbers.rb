# frozen_string_literal: true

module Omni
  # Mixed into CampaignPortfolioBudget: which numbers, and which Redis sets, belong to the portfolio.
  module CampaignPortfolioNumbers
    private

    def cloud_channels
      ::Channel::Whatsapp.where(provider: 'whatsapp_cloud')
    end

    def portfolio_channels
      cloud_channels.where("phone_number_health->>'business_portfolio_id' = ?", @portfolio_id)
    end

    def cloud_channels_of_waba(ids)
      cloud_channels.where("provider_config->>'business_account_id' IN (?)", ids)
    end

    # Another number of the same business account already knows the portfolio.
    def sibling_portfolio_id
      return unless @waba_id

      cloud_channels_of_waba([@waba_id]).where("phone_number_health->>'business_portfolio_id' IS NOT NULL")
                                        .order(:id).pick(Arel.sql("phone_number_health->>'business_portfolio_id'"))
    end

    # The business accounts whose numbers count here.
    def waba_ids
      @waba_ids ||= begin
        known = @portfolio_id ? portfolio_channels : cloud_channels.none
        (known.pluck(Arel.sql("provider_config->>'business_account_id'")) + [@waba_id]).compact_blank.uniq
      end
    end

    # What was counted by business account before the portfolio was known, reservations included.
    def carry_over(conn)
      return unless @portfolio_id

      waba_ids.each do |id|
        counted = conn.zrange("omni:budget:waba:#{id}", 0, -1, with_scores: true)
        conn.zadd(redis_key, counted.map(&:reverse), gt: true) if counted.any?
      end
    end

    def portfolio_inbox_ids
      scope = cloud_channels_of_waba(waba_ids)
      scope = scope.or(portfolio_channels) if @portfolio_id
      ids = scope.joins(:inbox).pluck('inboxes.id')
      ids.presence || [@channel_config.inbox_id]
    end
  end
end
