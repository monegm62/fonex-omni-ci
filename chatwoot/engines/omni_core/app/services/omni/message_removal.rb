# frozen_string_literal: true

module Omni
  # Deletes these messages with everything that belongs to them. What reports read stays: the conversation with its
  # events, ratings, scores and orders, and a note of each survey that was sent.
  class MessageRemoval
    # When messages of this conversation were deleted last, for the line in the chat.
    def self.deleted_at(conversation) = conversation.additional_attributes.to_h['messages_deleted_at']

    def initialize(account_id, page, ids)
      @account_id = account_id
      @page = page
      @ids = ids
    end

    def call
      return if @ids.empty?

      emptied = @page.emptied_by(@ids)
      Omni::PastSurvey.keep!(@ids)
      files
      copies
      %w[primary_actor secondary_actor].each do |actor|
        ::Notification.where("#{actor}_type": 'Message', "#{actor}_id": @ids).delete_all
      end
      ::Message.unscoped.where(id: @ids).delete_all
      Omni::Privacy::ConversationWords.empty!(@account_id, emptied)
      mark(@page.conversation_ids_of(@ids))
    end

    private

    def files
      attachments = ::Attachment.where(message_id: @ids)
      Omni::LeftFile.leave!(@account_id, 'Attachment', attachments.ids)
      attachments.delete_all
    end

    # The text of a public comment and of a call are kept a second time.
    def copies
      Omni::SocialComment.where(message_id: @ids).update_all(body: '')
      calls = Omni::ContactMerger::Call.where(account_id: @account_id, message_id: @ids)
      Omni::LeftFile.leave!(@account_id, 'Call', calls.ids)
      calls.update_all(transcript: nil)
    end

    # The chat says that something was here.
    def mark(conversation_ids)
      ::Conversation.where(id: conversation_ids).update_all(
        ["additional_attributes = COALESCE(additional_attributes, '{}'::jsonb) || jsonb_build_object('messages_deleted_at', ?::text)",
         Time.current.iso8601]
      )
    end
  end
end
