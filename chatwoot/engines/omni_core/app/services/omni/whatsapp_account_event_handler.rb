# frozen_string_literal: true

module Omni
  # Handles account-level WhatsApp webhooks (keyed by WABA id in entry[].id)
  # and Messenger messaging_policy_enforcement alerts without logging PII or payloads.
  class WhatsappAccountEventHandler
    extend Omni::MetaPagePolicyEnforcement

    ACCOUNT_LEVEL_FIELDS = %w[
      message_template_status_update
      template_category_update
      message_template_quality_update
      account_update
      account_alerts
      business_capability_update
      user_preferences
      phone_number_quality_update
    ].freeze

    PAUSING_TEMPLATE_EVENTS = %w[PAUSED DISABLED REJECTED FLAGGED PENDING_DELETION DELETED].freeze
    RESTRICTION_EVENTS = %w[ACCOUNT_RESTRICTION ACCOUNT_VIOLATION VIOLATION DISABLED_UPDATE ACCOUNT_LOCKED].freeze
    BAN_STATES = %w[DISABLE BANNED RESTRICTED].freeze

    class << self
      def account_level_field?(field)
        ACCOUNT_LEVEL_FIELDS.include?(field.to_s)
      end

      # channel_ids limits the event to the channels whose app secret signed the webhook.
      def handle_change!(waba_id:, change:, channel_ids: nil)
        hash = change.is_a?(Hash) ? change.deep_stringify_keys : {}
        field = hash['field'].to_s
        value = hash['value'].is_a?(Hash) ? hash['value'] : {}
        configs = waba_channel_configs(waba_id, channel_ids)
        if configs.empty?
          Rails.logger.warn("[Omni::WhatsappAccountEventHandler] ignored unknown WABA field=#{field} waba_id=#{waba_id}")
          return
        end

        dispatch(field, configs, value)
      end

      private

      def dispatch(field, configs, value)
        case field
        when 'message_template_status_update' then handle_template_status(configs, value)
        when 'template_category_update' then handle_template_category(configs, value)
        when 'message_template_quality_update' then handle_template_quality(configs, value)
        when 'phone_number_quality_update' then handle_phone_limit_event(configs, value)
        when 'account_update' then handle_account_update(configs, value)
        when 'account_alerts' then record_waba_audit(configs, 'whatsapp.account_alert', value.slice('alert_type', 'alert_severity'))
        when 'business_capability_update'
          record_waba_audit(configs, 'whatsapp.business_capability_updated',
                            value.slice('max_daily_conversation_per_phone', 'max_phone_numbers_per_business',
                                        'max_daily_conversations_per_business'))
        when 'user_preferences' then Omni::WhatsappUserPreferenceHandler.handle!(configs: configs, value: value)
        end
      end

      def waba_channel_configs(waba_id, signed_channel_ids)
        return [] if waba_id.blank?

        channel_ids = ::Channel::Whatsapp.where(provider: 'whatsapp_cloud')
                                         .where("provider_config->>'business_account_id' = ?", waba_id.to_s)
                                         .pluck(:id)
        channel_ids &= signed_channel_ids if signed_channel_ids
        return [] if channel_ids.empty?

        inbox_ids = ::Inbox.where(channel_type: 'Channel::Whatsapp', channel_id: channel_ids).pluck(:id)
        Omni::ChannelConfig.where(channel_kind: 'whatsapp_cloud', inbox_id: inbox_ids).includes(inbox: :channel).to_a
      end

      def handle_template_status(configs, value)
        enqueue_template_sync(configs)
        event = value['event'].to_s.upcase
        return unless PAUSING_TEMPLATE_EVENTS.include?(event)

        tpl_name = value['message_template_name'].to_s
        tpl_lang = value['message_template_language'].presence
        pause_campaigns!(configs, reason: 'template_not_approved', template_name: tpl_name, template_language: tpl_lang)
      end

      def handle_template_category(configs, value)
        enqueue_template_sync(configs)
        tpl_name = value['message_template_name'].to_s
        tpl_lang = value['message_template_language'].presence
        new_cat = value['new_category'].to_s.upcase
        record_waba_audit(configs, 'whatsapp.template_category_updated',
                          { template_name: tpl_name, previous_category: value['previous_category'], new_category: new_cat })
        return if new_cat.empty?

        configs.each do |cfg|
          scope = Omni::Campaign.for_account(cfg.account_id).running.where(channel_config_id: cfg.id, template_name: tpl_name)
          scope = scope.where(template_language: tpl_lang) if tpl_lang.present?
          scope = scope.where.not(template_category: new_cat) unless new_cat == 'AUTHENTICATION'
          scope.find_each { |camp| pause_one!(camp, 'template_not_approved') }
        end
      end

      def handle_template_quality(configs, value)
        enqueue_template_sync(configs)
        score = value['new_quality_score'].to_s.upcase
        tpl_name = value['message_template_name'].to_s
        tpl_lang = value['message_template_language'].presence
        if score == 'RED'
          pause_campaigns!(configs, reason: 'quality', template_name: tpl_name, template_language: tpl_lang)
        elsif score == 'YELLOW'
          record_waba_audit(configs, 'whatsapp.template_quality_warning', { template_name: tpl_name, quality_score: score })
        end
      end

      # phone_number_quality_update carries limit changes, never the authoritative quality colour.
      def handle_phone_limit_event(configs, value)
        target_configs = match_phone_configs(configs, value['display_phone_number'])
        record_waba_audit(target_configs, 'whatsapp.phone_limit_updated', value.slice('event', 'current_limit'))
        target_configs.each do |cfg|
          health = Whatsapp::HealthService.new(cfg.inbox.channel).sync_health_status!
          pause_campaigns!([cfg], reason: 'quality') if health[:quality_rating].to_s.upcase == 'RED'
        rescue StandardError => e
          Rails.logger.warn("[Omni::WhatsappAccountEventHandler] health sync failed channel_config_id=#{cfg.id} error=#{e.class}")
        end
      end

      def handle_account_update(configs, value)
        event = value['event'].to_s.upcase
        ban_state = value.dig('ban_info', 'waba_ban_state').to_s.upcase
        record_waba_audit(configs, 'whatsapp.account_update',
                          { event: event, ban_state: ban_state.presence, violation_type: value.dig('violation_info', 'violation_type') })
        return if ban_state == 'REINSTATE' # DISABLED_UPDATE also announces that the account is back.

        if RESTRICTION_EVENTS.include?(event) || value['restriction_info'].present? || BAN_STATES.include?(ban_state)
          pause_campaigns!(configs, reason: 'account_restricted')
          configs.each { |cfg| cfg.update!(connection_status: ban_state == 'DISABLE' ? 'disconnected' : 'warning') }
        elsif event == 'UTILITY_RESTRICTION' || value.dig('violation_info', 'violation_type').to_s.upcase.include?('UTILITY')
          pause_campaigns!(configs, reason: 'utility_restricted', category: 'UTILITY')
        end
      end

      def match_phone_configs(configs, display_phone_number)
        digits = display_phone_number.to_s.gsub(/\D/, '')
        return configs if digits.empty?

        matched = configs.select { |cfg| cfg.inbox.channel.phone_number.to_s.gsub(/\D/, '') == digits }
        matched.presence || configs
      end

      def enqueue_template_sync(configs)
        configs.each { |cfg| Omni::WhatsappTemplateSyncJob.perform_later(cfg.id) }
      end

      def pause_campaigns!(configs, reason:, template_name: nil, template_language: nil, category: nil)
        configs.each do |cfg|
          scope = Omni::Campaign.for_account(cfg.account_id).running.where(channel_config_id: cfg.id)
          scope = scope.where(template_name: template_name) if template_name.present?
          scope = scope.where(template_language: template_language) if template_language.present?
          scope = scope.where(template_category: category) if category.present?
          scope.find_each { |camp| pause_one!(camp, reason) }
        end
      end

      def pause_one!(campaign, reason)
        campaign.update!(status: 'paused', pause_reason: reason)
        Omni::AuditLog.record!(
          action: 'campaign.auto_paused', account_id: campaign.account_id,
          target_type: 'Omni::Campaign', target_id: campaign.id,
          metadata: { pause_reason: reason, template_name: campaign.template_name }
        )
      end

      def record_waba_audit(configs, action, metadata)
        configs.each do |cfg|
          Omni::AuditLog.record!(
            action: action, account_id: cfg.account_id,
            target_type: 'Omni::ChannelConfig', target_id: cfg.id,
            metadata: metadata.compact
          )
        end
      end
    end
  end
end
