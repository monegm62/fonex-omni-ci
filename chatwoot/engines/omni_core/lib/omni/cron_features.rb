# frozen_string_literal: true

module Omni
  # The recurring jobs that belong to one feature. CronSchedule registers them with its own.
  module CronFeatures
    def feature_schedule_hash
      {
        'omni_sla_sweep_job' => cron_entry('OMNI_SLA_SWEEP_CRON', '*/30 * * * * *', 'Omni::SlaSweepJob',
                                           'Marks SLA targets that became due soon or late'),
        'omni_help_views_flush' => cron_entry('OMNI_HELP_VIEWS_CRON', '* * * * *', 'Omni::HelpViewsFlushJob',
                                              'Writes the help article views counted in Redis'),
        'omni_help_cleanup' => cron_entry('OMNI_HELP_CLEANUP_CRON', '40 3 * * *', 'Omni::HelpCleanupJob',
                                          'Removes old help centre searches, votes and unused images'),
        'omni_instagram_token_refresh' => cron_entry('OMNI_INSTAGRAM_TOKEN_CRON', '20 4 * * *', 'Omni::InstagramTokenRefreshJob',
                                                     'Renews Instagram tokens before they run out'),
        'omni_store_event_sweep_job' => cron_entry('OMNI_STORE_EVENT_SWEEP_CRON', '*/5 * * * *', 'Omni::StoreEventSweepJob',
                                                   'Retries lost store events and removes their personal data after 30 days'),
        'omni_company_usage_rollup' => cron_entry('OMNI_COMPANY_USAGE_CRON', '*/15 * * * *', 'Omni::CompanyUsageRollupJob',
                                                  'Stores conversations and AI cost per company and day'),
        'omni_public_api_sweep_job' => cron_entry('OMNI_PUBLIC_API_SWEEP_CRON', '* * * * *', 'Omni::PublicApiSweepJob',
                                                  'Tries webhooks again and deletes old webhook logs and Idempotency-Keys'),
        'omni_privacy_sweep_job' => cron_entry('OMNI_PRIVACY_SWEEP_CRON', '* * * * *', 'Omni::PrivacySweepJob',
                                               'Goes on with exports and erases of personal data and deletes old export files'),
        'omni_message_cleanup_job' => cron_entry('OMNI_MESSAGE_CLEANUP_CRON', '*/5 * * * *', 'Omni::MessageCleanupJob',
                                                 'At night: counts, or once turned on deletes, messages older than the company keeps them'),
        'omni_licence_check_job' => cron_entry('OMNI_LICENCE_CHECK_CRON', '15 0 * * *', 'Omni::LicenceCheckJob',
                                               'Checks the licence of the installation and notes a new state')
      }
    end
  end
end
