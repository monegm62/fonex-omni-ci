# frozen_string_literal: true

module Omni
  # A marketing template to one person that is not part of a campaign (Omni::CampaignFrequencyCap).
  class MarketingSend < ApplicationRecord
    self.table_name = 'omni.marketing_sends'

    KEEP = 90.days

    belongs_to :account, class_name: '::Account'

    # What Meta refused did not reach the person, so it does not count.
    scope :counted, lambda { |account_id, since|
      where(account_id: account_id, created_at: since..)
        .joins('JOIN public.messages m ON m.id = omni.marketing_sends.message_id')
        .where.not('m.status' => ::Message.statuses[:failed])
    }
  end
end
