# frozen_string_literal: true

module Omni
  # Closes the comments of a muted post that nobody has taken. In batches: such a post can have thousands.
  class MutedPostCloseJob < ApplicationJob
    queue_as :low

    def perform(post_id)
      post = Omni::SocialPost.find_by(id: post_id)
      return unless post

      waiting(post).find_each(batch_size: 200) do |conversation|
        # Unmuted meanwhile: the rest stays.
        break unless post.reload.muted?

        close!(conversation)
      end
    end

    private

    def waiting(post)
      comments = Omni::SocialComment.where(channel_config_id: post.channel_config_id)
      ::Conversation.where(account_id: post.account_id, inbox_id: post.channel_config.inbox_id, assignee_id: nil)
                    .where(status: %i[open pending snoozed])
                    .where(id: comments.where(post_id: post.post_id).select(:conversation_id))
                    .where.not(id: comments.where.not(post_id: post.post_id).select(:conversation_id))
    end

    def close!(conversation)
      conversation.with_lock do
        # An agent may have taken it since the list was read.
        next if conversation.assignee_id.present? || conversation.resolved?

        conversation.update!(status: :resolved)
        Omni::ConversationEvent.record!(account: conversation.account, conversation: conversation, event_type: 'resolved',
                                        summary: 'The post was muted, the conversation was closed',
                                        metadata: { reason: 'post_muted' })
      end
    end
  end
end
