# frozen_string_literal: true

module Omni
  # Applies WhatsApp delivery status webhooks to Omni::CampaignRecipient rows.
  # Strictly scoped to the webhook's inbox and account so no payload can ever
  # mutate another workspace's or inbox's recipient.
  class CampaignStatusHandler
    BIZ_OPAQUE_REGEX = /\Aomni-cr:(\d+)\z/
    STATUS_RANK = Omni::CampaignRecipient::STATUS_RANK

    def self.handle!(inbox:, status:)
      new(inbox: inbox, status: status).call
    end

    def initialize(inbox:, status:)
      @inbox = inbox
      @status = status.is_a?(Hash) ? status.deep_stringify_keys : {}
    end

    def call
      return nil if @inbox.blank?

      failed_info = nil
      held = false
      updated = Omni::CampaignRecipient.transaction do
        recipient = find_recipient
        updates = recipient ? build_updates(recipient) : {}
        next if updates.empty?

        held = recipient.status == 'held'
        recipient.assign_attributes(updates)
        # The checks would read the campaign, the company and the id again: none of them changes here,
        # and the database itself refuses an id that is taken.
        recipient.save!(validate: false)
        failed_info = [recipient.error_code, recipient.error_title] if updates[:status] == 'failed' && recipient.error_code.present?
        recipient
      end
      return unless updated

      if failed_info
        Omni::CampaignOutcomeService.apply_webhook_failure!(
          recipient: updated, error_code: failed_info[0], error_title: failed_info[1], held: held
        )
      end
      Omni::CampaignOutcomeService.delivered!(updated.campaign) if %w[delivered read].include?(updated.status)
      updated
    end

    private

    # Found, locked and with its campaign in one statement: a big campaign brings millions of reports.
    def find_recipient
      scoped = Omni::CampaignRecipient
               .eager_load(:campaign).lock('FOR UPDATE OF campaign_recipients')
               .where(account_id: @inbox.account_id)
               .merge(Omni::Campaign.where(account_id: @inbox.account_id, inbox_id: @inbox.id))

      opaque = @status['biz_opaque_callback_data'].to_s
      if (match = BIZ_OPAQUE_REGEX.match(opaque))
        return scoped.find_by(id: match[1].to_i)
      end

      wamid = @status['id'].to_s
      return nil if wamid.empty?

      scoped.find_by(wamid: wamid)
    end

    def build_updates(recipient)
      raw_status = @status['status'].to_s.downcase
      ts = parsed_timestamp
      updates = transition_updates(recipient, raw_status, ts)
      return {} if updates.empty? && !backfill_needed?(recipient)

      merge_metadata!(updates, recipient)
      updates
    end

    def transition_updates(recipient, raw_status, occurred_at)
      case raw_status
      when 'held_for_quality_assessment' then held_updates(recipient, raw_status)
      when 'failed' then failed_updates(recipient, raw_status, occurred_at)
      when 'sent', 'delivered', 'read' then ranked_updates(recipient, raw_status, occurred_at)
      else {}
      end
    end

    def held_updates(recipient, raw_status)
      return {} unless Omni::CampaignRecipient::HELD_OVERRIDABLE_STATUSES.include?(recipient.status)
      return {} if recipient.status == 'held' && recipient.message_status == raw_status

      { status: 'held', message_status: raw_status }
    end

    def failed_updates(recipient, raw_status, occurred_at)
      return {} unless Omni::CampaignRecipient::FAILED_OVERRIDABLE_STATUSES.include?(recipient.status)
      return {} if recipient.status == 'failed' && recipient.failed_at.present?

      err = Array(@status['errors']).first
      err_hash = err.is_a?(Hash) ? err : {}
      {
        status: 'failed',
        message_status: raw_status,
        failed_at: recipient.failed_at || occurred_at,
        error_code: err_hash['code']&.to_s.presence || recipient.error_code,
        error_title: err_hash['title'].to_s.presence || err_hash['message'].to_s.presence || recipient.error_title
      }
    end

    def ranked_updates(recipient, raw_status, occurred_at)
      new_rank = STATUS_RANK[raw_status]
      current_rank = STATUS_RANK[recipient.status].to_i
      return {} if current_rank >= new_rank || (raw_status == 'sent' && recipient.status == 'failed')

      updates = { status: raw_status, message_status: raw_status }
      updates[:sent_at] = recipient.sent_at || occurred_at
      updates[:delivered_at] = recipient.delivered_at || occurred_at if new_rank >= 2
      updates[:read_at] = recipient.read_at || occurred_at if new_rank >= 3
      # A report settles a lost answer: "timed out" is no longer true of this message.
      updates.merge!(error_code: nil, error_title: nil) if recipient.status == 'unknown'
      updates
    end

    def backfill_needed?(recipient)
      return true if recipient.wamid.blank? && @status['id'].present?
      return true if recipient.pricing_category.blank? && @status.dig('pricing', 'category').present?

      recipient.billable.nil? && @status['pricing'].is_a?(Hash) && @status['pricing'].key?('billable')
    end

    def merge_metadata!(updates, recipient)
      updates[:wamid] = @status['id'].to_s if recipient.wamid.blank? && @status['id'].present?
      pricing = @status['pricing']
      return unless pricing.is_a?(Hash)

      updates[:pricing_category] = pricing['category'].to_s if recipient.pricing_category.blank? && pricing['category'].present?
      updates[:billable] = ActiveModel::Type::Boolean.new.cast(pricing['billable']) if recipient.billable.nil? && pricing.key?('billable')
    end

    def parsed_timestamp
      raw = @status['timestamp']
      epoch = Integer(raw.to_s, exception: false)
      epoch&.positive? ? Time.zone.at(epoch) : Time.current
    end
  end
end
