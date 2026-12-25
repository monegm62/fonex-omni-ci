# frozen_string_literal: true

module Omni
  # Extracts and records Messenger/Page messaging_policy_enforcement alerts (audit only).
  module MetaPagePolicyEnforcement
    def extract_page_policy_events(payload)
      return [] unless payload.is_a?(Hash) && payload['object'].to_s == 'page'

      Array(payload['entry']).flat_map do |entry|
        page_id = entry['id'].to_s
        Array(entry['changes']).filter_map do |change|
          next unless change['field'] == 'messaging_policy_enforcement'

          val = change['value']
          {
            channel_kind: 'messenger', event_kind: 'page_policy_enforcement',
            external_account_id: page_id, action: val.is_a?(Hash) ? val['action'].to_s : 'unknown'
          }
        end
      end
    end

    def handle_page_policy_enforcement!(channel_config:, event:)
      action = event[:action].presence || event['action'].presence || 'unknown'
      Rails.logger.warn(
        "[Omni::WhatsappAccountEventHandler] page_policy_enforcement account_id=#{channel_config.account_id} " \
        "channel_config_id=#{channel_config.id} action=#{action}"
      )
      Omni::AuditLog.record!(
        action: 'meta.page_policy_enforcement', account_id: channel_config.account_id,
        target_type: 'Omni::ChannelConfig', target_id: channel_config.id,
        metadata: { action: action, channel_kind: channel_config.channel_kind, external_account_id: channel_config.external_account_id }
      )
    end
  end
end
