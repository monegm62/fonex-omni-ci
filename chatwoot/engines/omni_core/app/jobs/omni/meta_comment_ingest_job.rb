# frozen_string_literal: true

module Omni
  class MetaCommentIngestJob < ApplicationJob
    queue_as :default

    def perform(channel_config_id, event_hash)
      config = Omni::ChannelConfig.find_by(id: channel_config_id)
      return unless config&.enabled?

      Omni::MetaCommentsWebhookService.new.ingest!(
        channel_config: config,
        event: event_hash.symbolize_keys
      )
    end
  end
end
