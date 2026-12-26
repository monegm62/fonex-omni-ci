# frozen_string_literal: true

module Omni
  module CommentRules
    # Somebody answers the private message we sent about their comment: the chat gets the comment as a note and
    # our message as it was sent, before their first line, so neither a person nor the AI Agent starts from nothing.
    module ChatContext
      LABELS = { 'en' => 'Comment', 'ar' => 'تعليق' }.freeze

      module_function

      # Meta took a private message for this comment. result: Meta's answer.
      def sent!(comment, result)
        message_id = result['message_id'].presence
        Omni::MetaReplyDelivery.remember_sent(message_id)
        comment.update!(dm_recipient_id: result['recipient_id'].presence, dm_message_id: message_id)
        return unless message_id

        # Meta's copy can be faster than its answer: then it was taken for an answer from Meta's own inbox.
        ::Message.where(account_id: comment.account_id, source_id: message_id, message_type: :outgoing)
                 .where.not(conversation_id: comment.conversation_id).find_each { |copy| Omni::PersonElsewhere.forget!(copy) }
      end

      # In a savepoint: whatever goes wrong here, the customer's own message is stored.
      def add!(conversation, source_id)
        return if source_id.blank?

        ActiveRecord::Base.transaction(requires_new: true) { add_waiting(conversation, source_id.to_s) }
      rescue StandardError => e
        Rails.logger.error("[Omni::CommentRules::ChatContext] conversation_id=#{conversation.id} #{e.class}")
      end

      def add_waiting(conversation, source_id)
        waiting = Omni::SocialComment.where(account_id: conversation.account_id, dm_recipient_id: source_id, dm_noted_at: nil)
        waiting.where(dm_replied_at: Omni::SocialComment::PRIVATE_REPLY_WINDOW.ago..).order(:id).each do |comment|
          # One statement, so two messages that arrive together write it once.
          next unless Omni::SocialComment.where(id: comment.id, dm_noted_at: nil).update_all(dm_noted_at: Time.current) == 1

          write(conversation, comment)
        end
      end

      def write(conversation, comment)
        shared = { account_id: conversation.account_id, inbox_id: conversation.inbox_id, message_type: :outgoing }
        label = LABELS[conversation.account.locale.to_s[0, 2]] || LABELS['en']
        conversation.messages.create!(**shared, private: true, content: "#{label}: #{comment.body}",
                                                content_attributes: { 'omni_kind' => 'note', 'omni_notice' => 'comment',
                                                                      'comment_id' => comment.id })
        sent = private_reply(comment)
        # Meta's own copy may be in the chat already.
        return if sent.nil? || conversation.inbox.messages.exists?(source_id: sent.source_id)

        # With Meta's id it is a copy: nothing is sent again.
        conversation.messages.create!(**shared, content: sent.content, source_id: sent.source_id, status: :delivered,
                                                content_attributes: sent.content_attributes.merge('omni_automated' => true))
      end

      def private_reply(comment)
        comment.conversation.messages.find_by(source_id: comment.dm_message_id) if comment.dm_message_id
      end
    end
  end
end
