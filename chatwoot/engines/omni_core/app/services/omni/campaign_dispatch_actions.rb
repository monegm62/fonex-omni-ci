# frozen_string_literal: true

module Omni
  # Applies per-recipient state transitions and side effects for CampaignDispatcher.
  module CampaignDispatchActions
    private

    def handle_decision(recipient, decision, num_bucket)
      case decision.action
      when :sent, :held
        apply_accepted!(recipient, decision, num_bucket)
      when :unknown
        # It may have left, so it counts against the budget and the frequency cap.
        settle!(recipient, status: 'unknown', sent_at: Time.current,
                           error_code: decision.error_code, error_title: decision.error_title)
        :continue
      when :retry_bucket, :retry_recipient
        handle_retry!(recipient, decision, num_bucket)
      when :pause
        requeue_recipient!(recipient, 0)
        Omni::CampaignOutcomeService.apply_decision!(campaign: @campaign, recipient: recipient, decision: decision)
        :paused
      when :failed
        apply_failed!(recipient, decision)
      end
    end

    def apply_failed!(recipient, decision)
      if settle!(recipient, status: 'failed', failed_at: Time.current,
                            error_code: decision.error_code, error_title: decision.error_title)
        Omni::CampaignOutcomeService.apply_decision!(campaign: @campaign, recipient: recipient, decision: decision)
      end
      campaign_still_running? ? :continue : :paused
    end

    def apply_accepted!(recipient, decision, num_bucket)
      settled = settle!(recipient, status: decision.action.to_s, wamid: decision.wamid,
                                   message_status: decision.message_status, sent_at: Time.current)
      recipient.update!(wamid: decision.wamid) if !settled && recipient.wamid.blank?
      num_bucket.reset_backoff!
      Omni::CampaignOutcomeService.apply_decision!(campaign: @campaign, recipient: recipient, decision: decision)
      :continue
    end

    def handle_retry!(recipient, decision, num_bucket)
      if recipient.attempts >= Omni::MetaErrorClassifier::MAX_RETRY_ATTEMPTS
        settle!(recipient, status: 'failed', failed_at: Time.current,
                           error_code: decision.error_code, error_title: decision.error_title)
        return :continue
      end

      delay = decision.retry_after || (decision.action == :retry_bucket ? num_bucket.backoff! : (4**recipient.attempts).to_f)
      requeue_recipient!(recipient, delay)
      decision.retry_after || decision.action == :retry_bucket ? delay : :continue
    end

    def mark_suppressed!(recipient, code, skip_key)
      settle!(recipient, status: 'failed', failed_at: Time.current, error_code: code, error_title: code.humanize)
      bump_skipped!(skip_key)
      :continue
    end

    def bump_skipped!(key)
      @campaign.with_lock do
        counts = (@campaign.skipped || {}).stringify_keys
        counts[key] = counts[key].to_i + 1
        @campaign.update_columns(skipped: counts, updated_at: Time.current)
      end
    end

    def reserve_frequency(recipient)
      return true unless @campaign.template_category == 'MARKETING'

      setting = Omni::WorkspaceSetting.find_by(account_id: @campaign.account_id) || Omni::WorkspaceSetting.new
      resolved = setting.resolved_campaign_settings
      Omni::CampaignFrequencyCap.reserve(
        account_id: @campaign.account_id, recipient_id: recipient.id,
        phone_hmac: recipient.phone_hmac, bsuid_hmac: recipient.bsuid_hmac,
        cap: resolved[:frequency_cap], window_days: resolved[:frequency_cap_days]
      )
    end

    def release_frequency(recipient)
      Omni::CampaignFrequencyCap.release(
        account_id: @campaign.account_id, recipient_id: recipient.id,
        phone_hmac: recipient.phone_hmac, bsuid_hmac: recipient.bsuid_hmac
      )
    end

    def pause_daily_limit!(recipient)
      requeue_recipient!(recipient, 0)
      extra = @budget.fallback_used? ? { unknown_limit_fallback: true } : {}
      Omni::CampaignOutcomeService.pause_campaign!(@campaign, 'daily_limit', extra_meta: extra)
      :paused
    end
  end
end
