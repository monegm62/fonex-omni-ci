# frozen_string_literal: true

module Omni
  # The one answer to "may this be sent from this number now?", used by create, scheduled start,
  # auto-resume, resume and dispatch; and the record of what Meta restricted.
  module CampaignSendGate
    # A pause for one of these also closes the number to other campaigns. nil: until lifted.
    RESTRICTION_WAITS = {
      'account_restricted' => nil, 'utility_restricted' => nil, 'spam_limit' => 24.hours, 'billing' => 1.hour,
      'portfolio_pacing' => 24.hours
    }.freeze
    BLOCKED_NUMBER_STATUSES = %w[BANNED RESTRICTED].freeze
    # What Meta says about a usable number; nothing at all is not an answer.
    HEALTHY_QUALITY = %w[GREEN YELLOW UNKNOWN].freeze
    PAUSABLE = %w[running scheduled paused].freeze

    class << self
      include Omni::CampaignRestrictionRecords

      # [pause_reason, message] when sending is not allowed, else nil.
      def blocker(campaign)
        check(config: campaign.channel_config, template_name: campaign.template_name,
              language: campaign.template_language, category: campaign.template_category)
      end

      def check(config:, template_name:, language:, category:)
        channel = config.inbox.channel
        restriction(config, category) || connection(config) || number(channel) ||
          template(channel, template_name, language, category)
      end

      # until_time: Meta's own expiry, when it gives one, and only while it is in the future.
      def restrict!(config, reason, until_time: nil)
        configs = reason == 'spam_limit' ? [config] : same_business_account(config)
        configs.each { |cfg| record!(cfg, reason, until_time) }
        pause_all!(configs, reason, category: ('UTILITY' if reason == 'utility_restricted'))
      end

      # What the screens may show: nil when no recorded restriction matters to this template category.
      # confirmable: an admin's "Meta lifted it" would be taken (see confirm_lifted!).
      def restriction_state(config, category = 'UTILITY')
        blocked = restriction(config, category)&.first
        clears = blocked == 'utility_restricted' ? :utility_restricted_at : :restriction_reason
        confirmable = open_ended_changes(config).key?(clears) && (!blocked.nil? || config.connection_status != 'connected')
        return unless blocked || confirmable

        reason = blocked || 'account_restricted'
        ends = reason == 'utility_restricted' ? config.utility_restricted_until : config.restricted_until
        { reason: reason, until: ends&.iso8601, active: !blocked.nil?, confirmable: confirmable }
      end

      # A banned, restricted or RED number.
      def number(channel)
        health = (channel.phone_number_health || {}).stringify_keys
        if BLOCKED_NUMBER_STATUSES.include?(health['status'].to_s.upcase)
          # A quality pause is polled, so the campaign can recover once Meta unblocks the number.
          return ['quality', 'Meta banned or restricted this number']
        end

        ['quality', 'Phone number quality is RED'] if health['quality_rating'].to_s.upcase == 'RED'
      end

      def pause_all!(configs, reason, category: nil)
        scope = Omni::Campaign.where(channel_config_id: configs.map(&:id), status: PAUSABLE)
        scope = scope.where(template_category: category) if category
        scope.find_each { |campaign| Omni::CampaignOutcomeService.pause_campaign!(campaign, reason) }
      end

      # Account and utility restrictions only: the others run out by themselves.
      def lift!(config)
        account = config.restriction_reason == 'account_restricted'
        config.update!({ utility_restricted_at: nil, utility_restricted_until: nil }
          .merge(account ? { restriction_reason: nil, restricted_at: nil, restricted_until: nil } : {}))
      end

      # The health answer says nothing about the account's restriction, so without an expiry from Meta only
      # REINSTATE or an admin who says so (with the number answering CONNECTED) ends it.
      def confirm_lifted!(config, user:)
        return if config.restricted_at.nil? && config.utility_restricted_at.nil?
        return unless healthy?(config)

        cleared = same_business_account(config).select { |cfg| lift_open_ended!(cfg) }
        return if cleared.empty?

        config.reload # the caller's copy may still carry the restriction
        Omni::AuditLog.record!(
          action: 'campaign.restriction_confirmed_lifted', actor_user_id: user&.id, account_id: config.account_id,
          target_type: 'Omni::ChannelConfig', target_id: config.id, metadata: {}
        )
      end

      def same_business_account(config)
        waba_id = config.inbox.channel.provider_config['business_account_id']
        return [config] if waba_id.blank?

        channel_ids = ::Channel::Whatsapp.where(provider: 'whatsapp_cloud')
                                         .where("provider_config->>'business_account_id' = ?", waba_id.to_s).select(:id)
        inbox_ids = ::Inbox.where(channel_type: 'Channel::Whatsapp', channel_id: channel_ids).select(:id)
        # Never beyond the workspace: the stored account id is typed in by its admin.
        Omni::ChannelConfig.where(account_id: config.account_id, inbox_id: inbox_ids).to_a
      end

      private

      def healthy?(config)
        health = Whatsapp::HealthService.new(config.inbox.channel).sync_health_status!
        health[:status].to_s.upcase == 'CONNECTED' && HEALTHY_QUALITY.include?(health[:quality_rating].to_s.upcase)
      rescue StandardError => e
        Rails.logger.warn("[Omni::CampaignSendGate] health check failed channel_config_id=#{config.id} error=#{e.class}")
        false
      end

      def restriction(config, category)
        if config.restriction_reason && (config.restricted_until.nil? || config.restricted_until.future?)
          return [config.restriction_reason, 'Meta restricted sending from this number']
        end
        return unless category == 'UTILITY' && config.utility_restricted_at
        return if config.utility_restricted_until&.past?

        ['utility_restricted', 'Meta restricted utility templates on this number']
      end

      def connection(config)
        ['channel_disconnected', 'Channel is not connected'] if config.connection_status == 'disconnected'
      end

      def template(channel, name, language, category)
        found = Array(channel.message_templates).find { |item| item['name'].to_s == name && item['language'].to_s == language }
        return ['template_not_approved', 'Template is no longer present on this channel'] unless found
        return ['template_not_approved', 'Template is not approved'] unless found['status'].to_s.casecmp?('APPROVED')
        # Also covers a template that became MARKETING or AUTHENTICATION after the campaign was made.
        return ['template_not_approved', 'Template category has changed'] unless found['category'].to_s.casecmp?(category)

        score = found['quality_score']
        score = score['score'] if score.is_a?(Hash)
        ['quality', 'Template quality is RED'] if score.to_s.upcase == 'RED'
      end
    end
  end
end
