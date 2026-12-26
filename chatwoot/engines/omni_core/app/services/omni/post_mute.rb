# frozen_string_literal: true

module Omni
  # "Mute post": new comments on the post do not reach the inbox, and those that wait for an agent are closed.
  # The comments stay on Facebook or Instagram. A conversation that a person holds is left to that person.
  class PostMute
    # It takes the post's comments from everybody, so not a supervisor who sees only some workgroups.
    def self.allowed?(account:, user:, role:)
      Omni::Rbac.at_least?(role, 'supervisor') &&
        !Omni::WorkgroupVisibilityScope.new(account: account, user: user, role: role).restricted?
    end

    # What the inbox shows beside the comments.
    def self.card(conversation, user:, role:)
      allowed = allowed?(account: conversation.account, user: user, role: role)
      Omni::SocialPost.of_conversation(conversation)&.as_card&.merge(can_mute: allowed)
    end

    def initialize(channel)
      @channel = channel
    end

    def on!(post_id, until_at: nil, by: nil, permalink: nil)
      post = Omni::SocialPost.for(@channel, post_id)
      post.update!(muted_at: Time.current, muted_until: until_at, muted_by_id: by&.id, skipped_comments: 0,
                   permalink: post.permalink || permalink)
      Omni::MutedPostCloseJob.perform_later(post.id)
      post
    end

    def self.off!(post)
      post.update!(muted_at: nil, muted_until: nil)
    end

    # Whether this new comment is left out; it is counted when it is.
    def skip?(event)
      muted = Omni::SocialPost.muted.where(channel_config_id: @channel.id, post_id: event[:post_id].to_s)
      return false if !muted.exists? || held_by_person?(event)

      # One statement, so two comments at the same moment both count. The page's own are not customers'.
      muted.update_all('skipped_comments = skipped_comments + 1') unless event[:commenter_id].to_s == @channel.external_account_id.to_s
      true
    end

    private

    def held_by_person?(event)
      ::Conversation.joins(:contact_inbox).where(account_id: @channel.account_id, inbox_id: @channel.inbox_id)
                    .where.not(assignee_id: nil).where.not(status: :resolved)
                    .exists?(contact_inboxes: { source_id: "#{event[:platform]}:#{event[:commenter_id]}" })
    end
  end
end
