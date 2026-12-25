# frozen_string_literal: true

module Omni
  # Registers Fonex Omni recurring background sweepers in sidekiq-cron on the high-priority
  # `monitors_live` queue and tunes sidekiq-cron's global poll interval so 15s jobs run on
  # real ~15s cadence instead of waiting 30s (Phase 2 🟡 9, Phase 4 🟡 9).
  module CronSchedule
    SOURCE_TAG = 'omni_core'
    SWEEPER_QUEUE = 'monitors_live'
    DISCONNECT_JOB_NAME = 'omni_agent_disconnect_sweep_job'
    HANDOVER_JOB_NAME = 'omni_handover_timeout_sweep_job'
    PURGE_UPLOADS_JOB_NAME = 'omni_purge_unattached_uploads_job'
    PURGE_CAMPAIGN_UPLOADS_JOB_NAME = 'omni_purge_expired_campaign_uploads_job'
    CAMPAIGN_WATCHDOG_JOB_NAME = 'omni_campaign_watchdog_job'
    CAMPAIGN_RETENTION_JOB_NAME = 'omni_campaign_retention_job'
    REPORT_METRICS_JOB_NAME = 'omni_report_metrics_refresh_job'
    PURGE_FLOW_REQUESTS_JOB_NAME = 'omni_purge_flow_requests_job'
    INACTIVITY_JOB_NAME = 'omni_inactivity_sweep_job'
    CHANNEL_HEALTH_JOB_NAME = 'omni_channel_health_sweep_job'
    SLA_JOB_NAME = 'omni_sla_sweep_job'

    class << self
      def poll_interval_sec
        val = Integer(ENV.fetch('OMNI_CRON_POLL_INTERVAL', 5), exception: false)
        val&.positive? ? val : 5
      end

      def schedule_hash
        {
          DISCONNECT_JOB_NAME => {
            'cron' => ENV.fetch('OMNI_DISCONNECT_SWEEP_CRON', '*/15 * * * * *'),
            'class' => 'Omni::AgentDisconnectSweepJob',
            'queue' => SWEEPER_QUEUE,
            'description' => 'Marks Fonex Omni agents disconnected after disconnect timeout without heartbeat'
          },
          HANDOVER_JOB_NAME => {
            'cron' => ENV.fetch('OMNI_HANDOVER_SWEEP_CRON', '*/15 * * * * *'),
            'class' => 'Omni::HandoverTimeoutSweepJob',
            'queue' => SWEEPER_QUEUE,
            'description' => 'Re-routes unanswered Fonex Omni conversations after handover timeout'
          },
          PURGE_UPLOADS_JOB_NAME => {
            'cron' => ENV.fetch('OMNI_PURGE_UPLOADS_CRON', '0 3 * * *'),
            'class' => 'Omni::PurgeUnattachedUploadsJob',
            'queue' => SWEEPER_QUEUE,
            'description' => 'Purges unattached ticket clipboard image blobs older than 24 hours'
          },
          REPORT_METRICS_JOB_NAME => {
            'cron' => ENV.fetch('OMNI_REPORT_METRICS_CRON', '*/30 * * * * *'),
            'class' => 'Omni::ReportMetricsRefreshJob',
            'queue' => SWEEPER_QUEUE,
            'description' => 'Refreshes stored per-conversation report metrics for changed conversations'
          },
          PURGE_FLOW_REQUESTS_JOB_NAME => {
            'cron' => ENV.fetch('OMNI_PURGE_FLOW_REQUESTS_CRON', '30 3 * * *'),
            'class' => 'Omni::PurgeFlowRequestsJob',
            'queue' => SWEEPER_QUEUE,
            'description' => 'Deletes week-old flow batch and action ids'
          }
        }.merge(campaign_schedule_hash, inactivity_schedule_hash, sla_schedule_hash)
      end

      def sla_schedule_hash
        { SLA_JOB_NAME => cron_entry('OMNI_SLA_SWEEP_CRON', '*/30 * * * * *', 'Omni::SlaSweepJob',
                                     'Marks SLA targets that became due soon or late') }
      end

      def inactivity_schedule_hash
        {
          INACTIVITY_JOB_NAME => cron_entry('OMNI_INACTIVITY_SWEEP_CRON', '* * * * *', 'Omni::InactivitySweepJob',
                                            'Warns and closes conversations whose customer stopped answering the bot'),
          CHANNEL_HEALTH_JOB_NAME => cron_entry('OMNI_CHANNEL_HEALTH_SWEEP_CRON', '*/5 * * * *', 'Omni::ChannelHealthSweepJob',
                                                'Evaluates channel silence/disconnection and notifies Admins once per incident')
        }
      end

      def campaign_schedule_hash
        {
          PURGE_CAMPAIGN_UPLOADS_JOB_NAME => cron_entry('OMNI_PURGE_CAMPAIGN_UPLOADS_CRON', '0 * * * *',
                                                        'Omni::PurgeExpiredCampaignUploadsJob',
                                                        'Deletes expired encrypted campaign audience uploads after 24 hours'),
          CAMPAIGN_WATCHDOG_JOB_NAME => cron_entry('OMNI_CAMPAIGN_WATCHDOG_CRON', '* * * * *', 'Omni::CampaignWatchdogJob',
                                                   'Recovers stuck campaign rows, starts scheduled campaigns, restarts dead dispatchers'),
          CAMPAIGN_RETENTION_JOB_NAME => cron_entry('OMNI_CAMPAIGN_RETENTION_CRON', '15 3 * * *', 'Omni::CampaignRetentionJob',
                                                    'Clears encrypted variables and phones after retention days while keeping opt-outs')
        }
      end

      def cron_entry(env_key, default_cron, klass, description)
        { 'cron' => ENV.fetch(env_key, default_cron), 'class' => klass, 'queue' => SWEEPER_QUEUE, 'description' => description }
      end

      def register!(force: false)
        return [] unless defined?(::Sidekiq::Cron::Job)
        return [] unless force || (defined?(::Sidekiq) && ::Sidekiq.server?)

        configure_poll_interval!
        errors = ::Sidekiq::Cron::Job.load_from_hash!(schedule_hash, source: SOURCE_TAG)
        ::Sidekiq.logger.error("[Omni::CronSchedule] Invalid cron entries: #{errors}") if errors.present?
        errors
      end

      private

      # Applies globally to all Sidekiq::Cron jobs in the Sidekiq server process (logged under A16, 🟡 9).
      def configure_poll_interval!
        return unless defined?(::Sidekiq::Cron) && ::Sidekiq::Cron.respond_to?(:configure)

        interval = poll_interval_sec
        ::Sidekiq::Cron.configure { |config| config.cron_poll_interval = interval }
      end
    end
  end
end
