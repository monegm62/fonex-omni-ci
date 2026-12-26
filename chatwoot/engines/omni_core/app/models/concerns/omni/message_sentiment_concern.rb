# frozen_string_literal: true

module Omni
  # Schedules Q3 customer sentiment classification after an incoming message commits.
  # Never blocks or slows webhook/message persistence.
  module MessageSentimentConcern
    private

    def omni_schedule_customer_sentiment
      Omni::CustomerSentiment.schedule!(self)
    rescue StandardError => e
      Rails.logger.warn("[Omni::MessageSentimentConcern] failed for message #{id}: #{e.class}")
    end
  end
end
