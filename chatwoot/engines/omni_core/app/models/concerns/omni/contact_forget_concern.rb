# frozen_string_literal: true

module Omni
  # A deleted contact is forgotten by omni-ai too (wayfinder #28), however it is
  # deleted. The ids are read before the conversations go; the call itself is a
  # retried job, so it never blocks or fails the deletion.
  module ContactForgetConcern
    extend ActiveSupport::Concern

    SLICE = 1_000

    included do
      # prepend: before `dependent: :destroy_async` detaches the conversations.
      before_destroy :omni_collect_ai_data, prepend: true
      after_destroy_commit :omni_forget_ai_data
    end

    private

    # Read here: by the after-commit hook the destroy_async job may have removed them.
    def omni_collect_ai_data
      @omni_forget_ids = ::Conversation.where(account_id: account_id, contact_id: id).pluck(:id)
      messages = ::Message.where(conversation_id: @omni_forget_ids).select(:id)
      @omni_forget_voice_ids = ::Attachment.where(file_type: :audio, message_id: messages).pluck(:message_id)
    end

    def omni_forget_ai_data
      ids = Array(@omni_forget_ids).each_slice(SLICE).to_a
      voice = Array(@omni_forget_voice_ids).each_slice(SLICE).to_a
      [ids.size, voice.size].max.times do |i|
        Omni::AiForgetJob.perform_later(account_id, ids[i] || [], voice[i] || [])
      end
    rescue StandardError => e
      Rails.logger.error("[Omni::ContactForgetConcern] omni-ai was not told about deleted contact #{id}: #{e.class}")
    end
  end
end
