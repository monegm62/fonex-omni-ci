# frozen_string_literal: true

module Omni
  # An Instagram Login token lives 60 days. Reading it in its last 10 days renews it, and after its
  # end marks the channel; this reads each one daily, so a quiet channel does not run out unseen.
  class InstagramTokenRefreshJob < ApplicationJob
    queue_as :low

    def perform
      ::Channel::Instagram.instagram_login.where(expires_at: ..10.days.from_now).find_each do |channel|
        channel.access_token unless Omni::CompanyStatus.closed?(channel.account_id)
      rescue StandardError => e
        Rails.logger.warn("[InstagramTokenRefreshJob] channel_id=#{channel.id} #{e.class}")
      end
      Omni::InstagramCommentToken.renew_all!
    end
  end
end
