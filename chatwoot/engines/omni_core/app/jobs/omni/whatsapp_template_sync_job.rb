# frozen_string_literal: true

module Omni
  class WhatsappTemplateSyncJob < ApplicationJob
    queue_as :default

    def perform(channel_config_id)
      config = Omni::ChannelConfig.find_by(id: channel_config_id)
      return unless config&.channel_kind == 'whatsapp_cloud'

      config.inbox.channel.sync_templates
      config.update!(connection_status: 'connected', last_error: nil)
    rescue StandardError => e
      config&.update!(connection_status: 'warning', last_error: e.message.truncate(240))
    end
  end
end
