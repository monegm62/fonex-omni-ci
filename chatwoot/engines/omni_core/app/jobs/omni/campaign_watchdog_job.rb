# frozen_string_literal: true

module Omni
  # Runs every minute on the `campaigns` queue:
  # - Marks stuck `sending` rows (> 5 min) as `unknown` (at-most-once).
  # - Starts due scheduled campaigns.
  # - Auto-resumes `daily_limit` campaigns when budget frees up or real tier appears.
  # - Restarts dead dispatchers (lock missing, ready pending rows left).
  # - Completes running campaigns with no pending or sending rows left.
  # - Pauses campaigns whose first results show a bad list.
  class CampaignWatchdogJob < ApplicationJob
    queue_as :campaigns

    STUCK_AFTER = 5.minutes
    QUALITY_STALE_AFTER = 10.minutes

    def perform
      now = Time.current
      @enqueued_ids = Set.new
      recover_stuck_rows!(now)
      cancel_leftover_rows!(now)
      check_number_quality!
      start_due_scheduled!(now)
      auto_resume_daily_limit!
      restart_dead_dispatchers!(now)
      complete_finished_campaigns!(now)
      # Last: it only protects, so nothing above may wait for it.
      Omni::CampaignEarlyStop.check_all!
    end

    private

    def recover_stuck_rows!(now)
      stuck = Omni::CampaignRecipient.where(status: 'sending').where('claimed_at < ?', now - STUCK_AFTER)
      # A dispatcher that holds its lock is alive and will settle its own rows.
      alive = stuck.distinct.pluck(:campaign_id).select { |id| Omni::CampaignDispatchLock.locked?(id) }
      stuck.where.not(campaign_id: alive).update_all(
        ['status = ?, error_code = ?, error_title = ?, sent_at = COALESCE(sent_at, claimed_at), updated_at = ?',
         'unknown', 'watchdog_timeout', 'Dispatcher stopped before response was recorded', now]
      )
    end

    # A cancel that crossed a dispatcher releasing its batch.
    def cancel_leftover_rows!(now)
      Omni::CampaignRecipient.where(status: 'pending', campaign_id: Omni::Campaign.where(status: 'cancelled').select(:id))
                             .update_all(status: 'cancelled', updated_at: now)
    end

    # Meta sends no webhook for a RED number, so numbers with campaigns to send are polled.
    def check_number_quality!
      waiting = Omni::Campaign.where(status: %w[running scheduled])
                              .or(Omni::Campaign.where(status: 'paused', pause_reason: %w[daily_limit quality]))
      Omni::ChannelConfig.where(id: waiting.select(:channel_config_id)).includes(inbox: :channel).find_each do |cfg|
        channel = cfg.inbox.channel
        refresh_health!(cfg, channel)
        reason, = Omni::CampaignSendGate.number(channel)
        Omni::CampaignSendGate.pause_all!([cfg], reason) if reason
      end
    end

    def refresh_health!(cfg, channel)
      checked = channel.phone_number_health_checked_at
      return if checked && checked > QUALITY_STALE_AFTER.ago

      Whatsapp::HealthService.new(channel).sync_health_status!
      channel.reload
    rescue StandardError => e
      Rails.logger.warn("[Omni::CampaignWatchdogJob] health check failed channel_config_id=#{cfg.id} error=#{e.class}")
    end

    def start_due_scheduled!(now)
      Omni::Campaign.where(status: 'scheduled').where(scheduled_at: ..now).find_each do |camp|
        blocked = Omni::CampaignSendGate.blocker(camp)
        next Omni::CampaignOutcomeService.pause_campaign!(camp, blocked.first) if blocked

        started = false
        camp.with_lock do
          next unless camp.status == 'scheduled'

          camp.update!(status: 'running', started_at: now)
          started = true
        end
        next unless started

        Omni::AuditLog.record!(
          action: 'campaign.started', account_id: camp.account_id,
          target_type: 'Omni::Campaign', target_id: camp.id, metadata: { scheduled: true }
        )
        enqueue_once(camp.id)
      end
    end

    def auto_resume_daily_limit!
      Omni::Campaign.includes(channel_config: { inbox: :channel })
                    .where(status: 'paused', pause_reason: 'daily_limit').find_each do |camp|
        next if Omni::CampaignSendGate.blocker(camp)

        snap = Omni::CampaignPortfolioBudget.for_channel(account_id: camp.account_id, channel_config: camp.channel_config)
        next if snap.exhausted?

        resumed = false
        previous_fallback = camp.budget_fallback_used
        camp.with_lock do
          next unless camp.status == 'paused' && camp.pause_reason == 'daily_limit'

          camp.update!(status: 'running', pause_reason: nil, budget_fallback_used: snap.fallback_used)
          resumed = true
        end
        next unless resumed

        Omni::AuditLog.record!(
          action: 'campaign.auto_resumed', account_id: camp.account_id,
          target_type: 'Omni::Campaign', target_id: camp.id,
          metadata: { pause_reason: 'daily_limit', previous_fallback: previous_fallback, new_limit: snap.limit }
        )
        enqueue_once(camp.id)
      end
    end

    def restart_dead_dispatchers!(now)
      Omni::Campaign.running.find_each do |camp|
        next if @enqueued_ids.include?(camp.id) || Omni::CampaignDispatchLock.locked?(camp.id)
        next if Omni::CampaignDispatchJob.queued?(camp.id)

        ready = Omni::CampaignRecipient
                .for_account(camp.account_id)
                .where(campaign_id: camp.id, status: 'pending')
                .where('next_attempt_at IS NULL OR next_attempt_at <= ?', now)
        # A store message has its own job; only one left behind needs this.
        ready = ready.where(updated_at: ..(now - STUCK_AFTER)) if camp.origin == 'store_event'
        # Quiet hours hold it: nothing is dead.
        enqueue_once(camp.id) if ready.exists? && !Omni::QuietHours.for_campaign(camp)&.covers?
      end
    end

    def enqueue_once(campaign_id)
      return unless @enqueued_ids.add?(campaign_id)

      Omni::CampaignDispatchJob.follow(campaign_id)
    end

    def complete_finished_campaigns!(now)
      Omni::Campaign.running.find_each do |camp|
        active = Omni::CampaignRecipient
                 .for_account(camp.account_id)
                 .where(campaign_id: camp.id, status: %w[pending sending])
                 .exists?
        next if active

        camp.with_lock do
          next if camp.recipients.where(status: %w[pending sending]).exists?

          camp.update!(status: 'completed', completed_at: now, pause_reason: nil) if camp.status == 'running'
        end
      end
    end
  end
end
