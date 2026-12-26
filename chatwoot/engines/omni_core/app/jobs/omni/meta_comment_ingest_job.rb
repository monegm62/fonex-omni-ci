# frozen_string_literal: true

module Omni
  class MetaCommentIngestJob < ApplicationJob
    queue_as :default

    def perform(channel_config_id, event_hash)
      config = Omni::ChannelConfig.find_by(id: channel_config_id)
      return unless config&.enabled? && !Omni::CompanyStatus.closed?(config.account_id)

      event = event_hash.symbolize_keys
      return Omni::MetaCommentState.apply!(config, event) if event[:event_kind] == 'comment_state'

      return if Omni::PostMute.new(config).skip?(event)

      comment = Omni::MetaCommentsWebhookService.new.ingest!(channel_config: config, event: event)
      return unless comment

      Omni::CommentRules::Enqueuer.call(comment)
      Omni::SocialPostContent.request!(config, event)
    end
  end
end
