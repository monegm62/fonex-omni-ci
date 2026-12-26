# frozen_string_literal: true

module Omni
  class SocialPostContentJob < ApplicationJob
    queue_as :low

    def perform(post_id)
      post = Omni::SocialPost.find_by(id: post_id)
      return unless post&.channel_config&.enabled? && Omni::CompanyStatus.active?(post.account_id)

      Omni::SocialPostContent.new(post).fetch!
    end
  end
end
