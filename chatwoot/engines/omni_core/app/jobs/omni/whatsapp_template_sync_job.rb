# frozen_string_literal: true

module Omni
  # Downloads the templates of a WhatsApp business account once, for all its numbers in the workspace,
  # and asks Meta at the same time how the account may send marketing templates.
  class WhatsappTemplateSyncJob < ApplicationJob
    queue_as :default

    WAIT = 30.seconds
    # Longer than any wait in the queue should be: after it a lost job no longer blocks the next one.
    WAITING_FOR = 10.minutes

    class << self
      # Meta sends one event per template: they share one download, half a minute after the first.
      def request(config)
        return unless ::Redis::Alfred.set(waiting_key(config), 1, nx: true, ex: WAITING_FOR.to_i)

        set(wait: WAIT).perform_later(config.id)
      end

      def request_for(channel)
        config = Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id, channel_kind: 'whatsapp_cloud')
        request(config) if config
      end

      def waiting_key(config)
        waba = config.inbox.channel.provider_config['business_account_id'].presence || "number-#{config.id}"
        "omni:wa_templates:waiting:#{config.account_id}:#{waba}"
      end
    end

    def perform(channel_config_id)
      config = Omni::ChannelConfig.find_by(id: channel_config_id)
      return unless config&.channel_kind == 'whatsapp_cloud'

      # Given back first: an event that comes during the download asks for another one.
      ::Redis::Alfred.delete(self.class.waiting_key(config))
      configs = [config, *(Omni::CampaignSendGate.same_business_account(config) - [config])]
      source, error = download(configs)
      # Whatever the download did: an unanswered question would start this job again with every marketing message.
      Omni::WhatsappMarketingRoute.new(source || config.inbox.channel).refresh!
      raise error if error && !source

      configs.each { |cfg| cfg.update!(connection_status: status_after(cfg, 'connected'), last_error: nil) }
    rescue StandardError => e
      config&.update!(connection_status: status_after(config, 'warning'), last_error: e.message.truncate(240))
    end

    private

    # The first number whose token gets an answer; the templates belong to the account, so the others take them.
    # Returns that number, or nil, and the last error.
    def download(configs)
      error = nil
      channels = configs.map { |cfg| cfg.inbox.channel }
      source = channels.find do |channel|
        channel.sync_templates
      rescue StandardError => e
        Rails.logger.warn("[Omni::WhatsappTemplateSyncJob] download failed channel_id=#{channel.id} error=#{e.class}")
        error = e
        nil
      end
      share(source, channels.without(source)) if source
      [source, error]
    end

    def share(source, channels)
      others = channels.reject { |channel| channel.message_templates == source.message_templates }
      return if others.empty?

      ::Channel::Whatsapp.where(id: others.map(&:id))
                         .update_all(message_templates: source.message_templates, message_templates_last_updated: Time.current)
      source.account.update_cache_key('inbox')
      others.each { |channel| Omni::StoreEvents::TemplateAlert.check!(channel, channel.message_templates, source.message_templates) }
    end

    # Meta disabled the account: reading its templates (which hides a failed fetch) never reopens it.
    def status_after(config, status)
      config.reload.connection_status == 'disconnected' ? 'disconnected' : status
    end
  end
end
