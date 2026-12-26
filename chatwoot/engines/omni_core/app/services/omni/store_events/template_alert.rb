# frozen_string_literal: true

module Omni
  module StoreEvents
    # A template that Meta paused, deleted or moved to another category stops its rule without a word: tell the admins.
    module TemplateAlert
      # before, after: the templates of the number as stored and as Meta just gave them.
      def self.check!(channel, before, after)
        return if before == after

        config = Omni::ChannelConfig.find_by(inbox_id: channel.inbox&.id)
        return unless config

        rules(config).each do |rule|
          next unless rule.usable_in?(before) && !rule.usable_in?(after)

          Omni::AuditLog.record!(
            action: 'store_events.template_unusable', account_id: rule.account_id,
            target_type: 'Omni::StoreEventRule', target_id: rule.id,
            metadata: { event_type: rule.event_type, template_name: rule.template_name }
          )
        end
      end

      # Meta says a day ahead that a template will change category: once for each workspace whose rule uses it.
      def self.notice!(configs, template_name:, category:, at:)
        configs.group_by(&:account_id).each do |account_id, own|
          next unless rules(own).exists?(template_name: template_name)

          metadata = { template_name: template_name, new_category: category, on: at&.to_date&.iso8601 }.compact
          told = Omni::AuditLog.where(account_id: account_id, action: 'store_events.template_category_notice')
          next if told.exists?(['metadata @> ?::jsonb', metadata.to_json])

          Omni::AuditLog.record!(
            action: 'store_events.template_category_notice', account_id: account_id,
            target_type: 'Omni::ChannelConfig', target_id: own.first.id, metadata: metadata
          )
        end
      end

      def self.rules(configs) = Omni::StoreEventRule.where(channel_config_id: configs, enabled: true)
      private_class_method :rules
    end
  end
end
