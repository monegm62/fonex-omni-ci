# frozen_string_literal: true

module Omni
  # Serializes campaigns and recipients for /api/omni/v1/campaigns* matching
  # omni-web's Campaign and CampaignRecipient TypeScript types. Numbers are
  # strictly masked and variables are never returned.
  module CampaignSerializer
    class << self
      def campaign(camp, counters:, include_detail: false)
        cfg = camp.channel_config
        channel_phone = cfg&.inbox&.channel.try(:phone_number)
        data = {
          id: camp.id,
          name: camp.name,
          channel: {
            id: cfg&.id,
            name: cfg&.inbox&.name.to_s,
            phone_masked: Omni::PhoneHmac.mask(channel_phone)
          },
          status: camp.status,
          pause_reason: camp.pause_reason,
          created_at: camp.created_at&.iso8601,
          counters: counters,
          template_name: camp.template_name,
          language: camp.template_language,
          scheduled_at: camp.scheduled_at&.iso8601,
          restriction: restriction(camp),
          quiet_until: quiet_until(camp)
        }
        return data unless include_detail

        data.merge(
          skipped: camp.skipped || {},
          budget_fallback_used: camp.budget_fallback_used,
          failure_reasons: top_failure_reasons(camp)
        )
      end

      # A running campaign that sends nothing now, and when it goes on.
      def quiet_until(camp)
        quiet = Omni::QuietHours.for_campaign(camp) if camp.status == 'running'
        quiet.over_at.utc.iso8601 if quiet&.covers?
      end

      # Only a paused campaign asks what still holds its number.
      def restriction(camp)
        return unless camp.status == 'paused' && camp.channel_config

        Omni::CampaignSendGate.restriction_state(camp.channel_config, camp.template_category)
      end

      def recipient(rec, accessible_conversation_ids: [])
        masked = if rec.phone_e164.present?
                   Omni::PhoneHmac.mask(rec.phone_e164)
                 else
                   rec.bsuid_hmac.present? ? 'BSUID' : 'erased' # the number was purged by retention
                 end
        conversation_id = (rec.conversation_id if accessible_conversation_ids.include?(rec.conversation_id))
        {
          id: rec.id,
          phone_masked: masked,
          status: rec.status,
          sent_at: rec.sent_at&.iso8601,
          delivered_at: rec.delivered_at&.iso8601,
          read_at: rec.read_at&.iso8601,
          failed_at: rec.failed_at&.iso8601,
          replied_at: rec.replied_at&.iso8601,
          error_code: rec.error_code,
          error_title: rec.error_title,
          conversation_id: conversation_id
        }
      end

      def top_failure_reasons(camp, limit: 10)
        rows = Omni::CampaignCountersService.keep(camp, 'reasons') { failure_rows(camp, limit) }
        rows.map do |code, title, count|
          { error_code: code, error_title: title.presence || 'Unknown error', count: count.to_i }
        end
      end

      private

      def failure_rows(camp, limit)
        Omni::CampaignRecipient
          .for_account(camp.account_id)
          .where(campaign_id: camp.id, status: 'failed')
          .where('error_code IS NULL OR error_code NOT IN (?)', Omni::CampaignCountersService::SUPPRESSED_CODES)
          .group(:error_code, :error_title)
          .order(Arel.sql('COUNT(*) DESC'))
          .limit(limit)
          .pluck(Arel.sql('error_code, error_title, COUNT(*)'))
      end
    end
  end
end
