# frozen_string_literal: true

module Omni
  # Once after the upgrade, started by hand: channels connected before never asked Meta for policy
  # events, and comment channels never asked for anything. Takes only channels whose subscription was
  # never kept, so it can be started again, for example for a company that was suspended.
  class MetaSubscribeExistingJob < ApplicationJob
    queue_as :low

    KINDS = %w[messenger facebook_comments instagram_comments].freeze
    PART = 20
    PAUSE = 30.seconds

    def perform(after_id = 0)
      part = Omni::ChannelConfig.where(channel_kind: KINDS, enabled: true, webhook_state: nil, id: (after_id + 1)..)
                                .where("account_proof IS DISTINCT FROM 'mismatch'")
                                .includes(inbox: :channel).order(:id).limit(PART).to_a
      part.each { |config| subscribe(config) if Omni::CompanyStatus.active?(config.account_id) }
      self.class.set(wait: PAUSE).perform_later(part.last.id) if part.size == PART
    end

    private

    def subscribe(config)
      Omni::MetaPageSubscriber.call(config)
    rescue StandardError => e
      Rails.logger.warn("[MetaSubscribeExistingJob] channel_config_id=#{config.id} #{e.class}")
    end
  end
end
