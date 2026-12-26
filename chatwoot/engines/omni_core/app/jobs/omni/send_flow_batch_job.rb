# frozen_string_literal: true

module Omni
  # Sends a flow batch one message after the other. A channel service skips a message that already
  # has its channel id, so running this again does not send it twice.
  class SendFlowBatchJob < ApplicationJob
    queue_as :high

    def perform(message_ids)
      message_ids.each do |id|
        ::SendReplyJob.perform_now(id)
      rescue StandardError => e
        # The rest of the batch still goes out; the class only, messages carry customer text.
        Rails.logger.error("[Omni::SendFlowBatchJob] message #{id} not sent: #{e.class}")
      end
    end
  end
end
