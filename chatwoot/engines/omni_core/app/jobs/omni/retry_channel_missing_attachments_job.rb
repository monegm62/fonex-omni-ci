# frozen_string_literal: true

module Omni
  # Retries all recent messages with missing WhatsApp attachments after a channel's token is renewed, or two
  # and ten minutes after a download failed.
  class RetryChannelMissingAttachmentsJob < ApplicationJob
    queue_as :low

    # One pair of tries for all files of an inbox that failed together.
    def self.later(inbox_id)
      return unless ::Redis::Alfred.set("omni:missing_attachment:later:#{inbox_id}", '1', nx: true, ex: 100)

      [2.minutes, 10.minutes].each { |wait| set(wait: wait).perform_later(inbox_id) }
    end

    def perform(inbox_id)
      inbox = Inbox.find_by(id: inbox_id)
      return unless inbox&.channel.is_a?(Channel::Whatsapp)

      cutoff = Omni::MissingAttachmentRetryService::MEDIA_RETENTION.ago
      messages = Message.where(inbox_id: inbox.id)
                        .where('created_at >= ?', cutoff)
                        .where("(messages.content_attributes #>> '{}')::jsonb ? :key",
                               key: Omni::MissingAttachmentRetryService::KEY)
                        .order(created_at: :desc)
                        .limit(200)
                        .to_a

      messages.each do |message|
        result = Omni::MissingAttachmentRetryService.call(message)
        break if result == :unauthorized
      rescue StandardError => e
        Rails.logger.warn("[Omni::RetryChannelMissingAttachmentsJob] message=#{message.id} failed: #{e.class}")
      end
    end
  end
end
