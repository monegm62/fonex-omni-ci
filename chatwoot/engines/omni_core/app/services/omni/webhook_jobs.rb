# frozen_string_literal: true

module Omni
  # The jobs that carry what a channel's webhook brought in: the customer's messages, numbers and names.
  module WebhookJobs
    MESSAGES = %w[Webhooks::FacebookEventsJob Webhooks::InstagramEventsJob Webhooks::LineEventsJob Webhooks::SmsEventsJob
                  Webhooks::TelegramEventsJob Webhooks::TiktokEventsJob Webhooks::TwilioEventsJob Webhooks::WhatsappEventsJob].freeze
    OTHERS = %w[Webhooks::FacebookDeliveryJob Webhooks::TwilioDeliveryStatusJob Omni::MetaCommentIngestJob].freeze

    def self.prepare!
      # Chatwoot puts some channels behind contact exports: customers' messages have a queue of their own.
      MESSAGES.each { |name| name.constantize.queue_as(:omni_inbound) }
      # Their arguments stay out of the log.
      (MESSAGES + OTHERS).each { |name| name.constantize.log_arguments = false }
    end
  end
end
