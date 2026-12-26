# frozen_string_literal: true

module Omni
  # Handles account-level WhatsApp webhooks (keyed by WABA id in entry[].id)
  # and Messenger messaging_policy_enforcement alerts without logging PII or payloads.
  class WhatsappAccountEventHandler
    ACCOUNT_LEVEL_FIELDS = %w[
      message_template_status_update
      template_category_update
      message_template_quality_update
      account_update
      account_alerts
      business_capability_update
      user_preferences
      phone_number_quality_update
      account_review_update
    ].freeze

    PAUSING_TEMPLATE_EVENTS = %w[PAUSED DISABLED REJECTED FLAGGED PENDING_DELETION DELETED].freeze
    # A violation is Meta's warning; it restricts only when the event also lists a restriction or a ban.
    RESTRICTION_EVENTS = %w[ACCOUNT_RESTRICTION DISABLED_UPDATE ACCOUNT_LOCKED].freeze
    BAN_STATES = %w[DISABLE BANNED RESTRICTED].freeze
    # The company accepted the terms of the Marketing Messages API: ask Meta how it sends now.
    TERMS_EVENT = 'MM_LITE_TERMS_SIGNED'

    class << self
      include Omni::WhatsappAccountRestrictionEvents

      def account_level_field?(field)
        ACCOUNT_LEVEL_FIELDS.include?(field.to_s)
      end

      # channel_ids limits the event to the channels whose app secret signed the webhook.
      def handle_change!(waba_id:, change:, channel_ids: nil, time: nil)
        hash = change.is_a?(Hash) ? change.deep_stringify_keys : {}
        field = hash['field'].to_s
        value = hash['value'].is_a?(Hash) ? hash['value'] : {}
        value = value.merge('event_time' => time.to_s) if time.present?
        # Meta puts the portfolio's id, not the account's, on the event that its terms were accepted.
        waba_id = value['waba_id'] || value.dig('waba_info', 'waba_id') || waba_id if value['event'] == TERMS_EVENT
        configs = waba_channel_configs(waba_id, channel_ids)
        if configs.empty?
          Rails.logger.warn("[Omni::WhatsappAccountEventHandler] ignored unknown WABA field=#{field} waba_id=#{waba_id}")
          return
        end

        Omni::WhatsappAppWebhook.event_seen!(configs)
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
        when 'account_review_update' then handle_account_review(configs, value)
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
        Omni::ChannelConfig.where(channel_kind: 'whatsapp_cloud', inbox_id: inbox_ids).includes(inbox: :channel).order(:id).to_a
      end

      def handle_template_status(configs, value)
        enqueue_template_sync(configs)
        event = value['event'].to_s.upcase
        return unless PAUSING_TEMPLATE_EVENTS.include?(event)

        tpl_name = value['message_template_name'].to_s
        tpl_lang = template_language(value)
        pause_campaigns!(configs, reason: 'template_not_approved', template_name: tpl_name, template_language: tpl_lang)
      end

      def handle_template_category(configs, value)
        enqueue_template_sync(configs)
        tpl_name = value['message_template_name'].to_s
        tpl_lang = template_language(value)
        new_cat = value['new_category'].to_s.upcase
        record_waba_audit(configs, 'whatsapp.template_category_updated',
                          { template_name: tpl_name, previous_category: value['previous_category'], new_category: new_cat })
        return if new_cat.empty?
        # A day ahead: the category that is coming is in correct_category, new_category is still today's.
        return notice_category(configs, value, tpl_name) if value['correct_category'].present?

        configs.each do |cfg|
          Omni::CsatCategoryAlert.check!(channel_config: cfg, template_name: tpl_name,
                                         previous_category: value['previous_category'], new_category: new_cat)
          scope = open_campaigns(cfg).where(template_name: tpl_name)
          scope = scope.where(template_language: tpl_lang) if tpl_lang.present?
          scope = scope.where.not(template_category: new_cat) unless new_cat == 'AUTHENTICATION'
          scope.find_each { |camp| Omni::CampaignOutcomeService.pause_campaign!(camp, 'template_not_approved') }
        end
      end

      def notice_category(configs, value, template_name)
        at = Integer(value['category_update_timestamp'].to_s, exception: false)
        Omni::StoreEvents::TemplateAlert.notice!(configs, template_name: template_name, category: value['correct_category'].to_s.upcase,
                                                          at: (Time.zone.at(at) if at))
      end

      def handle_template_quality(configs, value)
        enqueue_template_sync(configs)
        score = value['new_quality_score'].to_s.upcase
        tpl_name = value['message_template_name'].to_s
        tpl_lang = template_language(value)
        if score == 'RED'
          pause_campaigns!(configs, reason: 'quality', template_name: tpl_name, template_language: tpl_lang)
        elsif score == 'YELLOW'
          record_waba_audit(configs, 'whatsapp.template_quality_warning', { template_name: tpl_name, quality_score: score })
        end
      end

      # Webhooks write the locale as en-US; templates and campaigns keep en_US.
      def template_language(value)
        value['message_template_language'].to_s.tr('-', '_').presence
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

      def match_phone_configs(configs, display_phone_number)
        digits = display_phone_number.to_s.gsub(/\D/, '')
        return configs if digits.empty?

        matched = configs.select { |cfg| cfg.inbox.channel.phone_number.to_s.gsub(/\D/, '') == digits }
        matched.presence || configs
      end

      def enqueue_template_sync(configs) = configs.each { |cfg| Omni::WhatsappTemplateSyncJob.request(cfg) }

      # Returns the numbers that had something to pause.
      def pause_campaigns!(configs, reason:, template_name: nil, template_language: nil)
        configs.select do |cfg|
          scope = open_campaigns(cfg)
          scope = scope.where(template_name: template_name) if template_name.present?
          scope = scope.where(template_language: template_language) if template_language.present?
          scope.to_a.map { |camp| Omni::CampaignOutcomeService.pause_campaign!(camp, reason) }.any?
        end
      end

      # pause_campaign! decides under a lock which of these may change.
      def open_campaigns(cfg)
        Omni::Campaign.for_account(cfg.account_id).where(channel_config_id: cfg.id, status: %w[running scheduled paused])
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
