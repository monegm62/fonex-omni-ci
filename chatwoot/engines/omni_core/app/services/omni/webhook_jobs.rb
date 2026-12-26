# frozen_string_literal: true

module Omni
  # The jobs that carry what a channel's webhook brought in: the customer's messages, numbers and names.
  module WebhookJobs
    MESSAGES = %w[Webhooks::FacebookEventsJob Webhooks::InstagramEventsJob Webhooks::LineEventsJob Webhooks::SmsEventsJob
                  Webhooks::TelegramEventsJob Webhooks::TiktokEventsJob Webhooks::TwilioEventsJob Webhooks::WhatsappEventsJob].freeze
    OTHERS = %w[Webhooks::FacebookDeliveryJob Webhooks::TwilioDeliveryStatusJob Omni::MetaCommentIngestJob].freeze

    # Reports of a campaign only: every person it reaches brings three, sixty and more a second, for hours.
    # A mixed payload goes with the reports of chats, whose ticks an agent looks at. So does a refusal: it can stop the
    # campaign, or take a person off the list, and must not wait behind a backlog.
    def self.reports_queue(entries)
      statuses = Array(entries).flat_map { |entry| Array(entry[:changes]) }.flat_map { |change| Array(change.dig(:value, :statuses)) }
      later = statuses.all? do |status|
        status[:status] != 'failed' && status[:biz_opaque_callback_data].to_s.match?(Omni::CampaignStatusHandler::BIZ_OPAQUE_REGEX)
      end
      later ? :omni_reports : :medium
    end

    def self.prepare!
      # Chatwoot puts some channels behind contact exports: customers' messages have a queue of their own.
      MESSAGES.each { |name| name.constantize.queue_as(:omni_inbound) }
      # Their arguments stay out of the log.
      (MESSAGES + OTHERS).each { |name| name.constantize.log_arguments = false }
    end
  end
end
