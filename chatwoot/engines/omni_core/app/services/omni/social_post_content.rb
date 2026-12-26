# frozen_string_literal: true

module Omni
  # What a post or an ad says, asked from Meta once and kept, so that the agent sees what a comment is about.
  class SocialPostContent
    def initialize(post, graph: Omni::MetaGraphClient.new)
      @post = post
      @channel = post.channel_config
      @graph = graph
    end

    # Instagram names the ad with a comment under an ad or a boosted post; Facebook does not.
    # https://developers.facebook.com/docs/graph-api/webhooks/reference/instagram
    def self.ad_of(change)
      media = change['value']['media']
      return unless media.is_a?(Hash) && media['ad_id'].present?

      { id: media['ad_id'].to_s, title: media['ad_title'], original_media_id: media['original_media_id'] }.compact
    end

    # A post is asked for once; again only after a while, when Meta gave nothing.
    def self.request!(channel, event)
      return if event[:post_id].blank?

      post = Omni::SocialPost.for(channel, event[:post_id])
      ad = event[:ad].to_h.symbolize_keys
      if ad[:id].present? && post.ad_id.blank?
        post.update!(ad_id: ad[:id], ad_title: ad[:title].to_s.first(255).presence, original_media_id: ad[:original_media_id])
      end
      ask(Omni::SocialPost.where(id: post.id, content_at: nil))
    end

    # Somebody opened the conversation: Meta's link to the picture may have ended.
    def self.refresh!(conversation)
      post = Omni::SocialPost.of_conversation(conversation)
      ask(Omni::SocialPost.where(id: post.id).where(content_at: ...Omni::SocialPost::PICTURE_LASTS.ago)) if post&.persisted?
    end

    def self.ask(posts)
      due = posts.where('content_asked_at IS NULL OR content_asked_at < ?', Omni::SocialPost::ASK_AGAIN.ago)
      id = due.pick(:id)
      # The update decides between two at the same moment.
      Omni::SocialPostContentJob.perform_later(id) if id && due.update_all(content_asked_at: Time.current).positive?
    end
    private_class_method :ask

    def fetch!
      token = @channel.credentials['page_access_token'].presence || @channel.credentials['access_token'].presence
      return unless token

      # The copy of a post that runs as an ad cannot always be read; the post it was made from can.
      found = @graph.post_content(post_id: @post.original_media_id.presence || @post.post_id, platform: platform, access_token: token)
      own = own?(found)
      @post.update!(content_at: Time.current, body: (found['text'].to_s.first(5000).presence if own),
                    permalink: Omni::AdReferralRecorder.link(found['permalink']) || @post.permalink,
                    image_url: (Omni::AdReferralRecorder.link(found['image']) if own))
    rescue Omni::MetaGraphClient::ApiError => e
      # The comment is there all the same. Meta's text can name the token's owner: only its code is logged.
      Rails.logger.warn("[Omni::SocialPostContent] post #{@post.id} not read: #{e.code_label || 'no answer'}")
    end

    private

    # A visitor can write on a Facebook page: that is a person's text, and no erase would find it here.
    # Instagram sends comments on the account's own media only, and its API does not name another author.
    def own?(found)
      platform == 'instagram' || found['author'].to_s == @channel.external_account_id.to_s
    end

    def platform = @channel.channel_kind == 'instagram_comments' ? 'instagram' : 'facebook'
  end
end
