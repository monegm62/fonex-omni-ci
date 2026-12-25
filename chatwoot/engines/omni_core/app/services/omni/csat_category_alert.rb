# frozen_string_literal: true

module Omni
  # Emits an admin alert (audit log + warning log) if Meta re-categorizes a
  # channel's CSAT template away from UTILITY. Makes no automatic changes.
  module CsatCategoryAlert
    class << self
      def check!(channel_config:, template_name:, previous_category:, new_category:)
        new_cat = new_category.to_s.upcase
        return false if new_cat.empty? || new_cat == 'UTILITY'
        return false unless csat_template?(channel_config, template_name)

        Omni::AuditLog.record!(
          action: 'whatsapp.csat_template_recategorized_alert',
          account_id: channel_config.account_id,
          target_type: 'Omni::ChannelConfig',
          target_id: channel_config.id,
          metadata: {
            template_name: template_name.to_s,
            previous_category: previous_category.to_s.presence,
            new_category: new_cat,
            severity: 'warning'
          }.compact
        )
        Rails.logger.warn(
          "[Omni::CsatCategoryAlert] CSAT template recategorized channel_config_id=#{channel_config.id} " \
          "template=#{template_name} new_category=#{new_cat}"
        )
        true
      end

      private

      def csat_template?(channel_config, template_name)
        name = template_name.to_s
        return false if name.empty?

        inbox = channel_config.inbox
        configured = inbox.try(:csat_config)&.dig('template', 'name').to_s
        return true if configured.present? && configured == name

        defined?(::CsatTemplateNameService) && ::CsatTemplateNameService.csat_template_name(inbox.id) == name
      end
    end
  end
end
