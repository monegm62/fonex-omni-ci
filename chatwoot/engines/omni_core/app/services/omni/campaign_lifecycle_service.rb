# frozen_string_literal: true

module Omni
  # Handles manual campaign cancel and resume transitions with optimistic locking
  # and strict safety checks: resume is refused (409) while the pause reason is
  # still active (e.g. template unapproved, channel disconnected, RED quality,
  # exhausted portfolio budget, or account/utility restriction).
  class CampaignLifecycleService
    class ConflictError < StandardError; end

    CANCELLABLE_STATUSES = %w[running scheduled paused].freeze

    def initialize(campaign:, user:, request: nil)
      @campaign = campaign
      @user = user
      @request = request
    end

    def cancel!
      now = Time.current
      @campaign.with_lock do
        unless CANCELLABLE_STATUSES.include?(@campaign.status)
          raise ConflictError, "Cannot cancel a campaign in status '#{@campaign.status}'"
        end

        @campaign.update!(status: 'cancelled', cancelled_at: now, pause_reason: nil)
        Omni::CampaignRecipient
          .for_account(@campaign.account_id)
          .where(campaign_id: @campaign.id, status: 'pending')
          .update_all(status: 'cancelled', updated_at: now)
      end
      record_audit!('campaign.cancelled')
      @campaign
    end

    def resume!(confirm_restriction_lifted: false)
      Omni::CampaignSendGate.confirm_lifted!(@campaign.channel_config, user: @user) if confirm_restriction_lifted
      @campaign.with_lock do
        raise ConflictError, 'Only paused campaigns can be resumed' unless @campaign.status == 'paused'

        blocker = active_pause_blocker
        raise ConflictError, blocker if blocker

        @campaign.update!(status: resumed_status, pause_reason: nil, unknown_error_code: nil,
                          unknown_error_streak: 0, no_answer_streak: 0)
      end
      record_audit!('campaign.resumed')
      Omni::CampaignDispatchJob.follow(@campaign.id) if @campaign.status == 'running'
      @campaign
    end

    private

    # A campaign paused before its time goes back to waiting for it.
    def resumed_status
      @campaign.started_at.nil? && @campaign.scheduled_at&.future? ? 'scheduled' : 'running'
    end

    def active_pause_blocker
      cfg = @campaign.channel_config.reload
      return 'Account restriction is still active' if unrecorded_restriction?(cfg)

      blocked = Omni::CampaignSendGate.blocker(@campaign)
      return blocked.last if blocked

      budget_blocker(cfg) if @campaign.pause_reason == 'daily_limit'
    end

    # Paused as restricted with no stored restriction: the connection status is all there is to go by.
    def unrecorded_restriction?(cfg)
      %w[account_restricted utility_restricted].include?(@campaign.pause_reason) &&
        cfg.restricted_at.nil? && cfg.utility_restricted_at.nil? && cfg.connection_status != 'connected'
    end

    def budget_blocker(cfg)
      snap = Omni::CampaignPortfolioBudget.for_channel(account_id: @campaign.account_id, channel_config: cfg)
      snap.exhausted? ? 'Daily portfolio messaging limit is still exhausted' : nil
    end

    def record_audit!(action)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user&.id, account_id: @campaign.account_id,
        target_type: 'Omni::Campaign', target_id: @campaign.id,
        metadata: { status: @campaign.status, pause_reason: @campaign.pause_reason },
        request: @request
      )
    end
  end
end
