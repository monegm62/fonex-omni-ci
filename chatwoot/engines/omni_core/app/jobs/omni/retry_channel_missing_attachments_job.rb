# frozen_string_literal: true

module Omni
  # Retries all recent messages with missing WhatsApp attachments after a channel's token is renewed.
  class RetryChannelMissingAttachmentsJob < ApplicationJob
    queue_as :low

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
