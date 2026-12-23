# frozen_string_literal: true

module Omni
  # Retries campaign reply attribution when the after_create_commit hook failed
  # transiently. Only message_id is passed as a job argument (no PII).
  class CampaignReplyRetryJob < ApplicationJob
    queue_as :campaigns

    def perform(message_id)
      message = ::Message.find_by(id: message_id)
      return unless message

      Omni::CampaignReplyAttributionService.handle!(message)
    end
  end
end
