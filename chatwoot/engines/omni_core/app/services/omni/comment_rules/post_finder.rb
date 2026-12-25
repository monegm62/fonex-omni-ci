# frozen_string_literal: true

module Omni
  module CommentRules
    # The posts a rule can be limited to: the latest ones Meta lists for the channel, and the
    # ones people already commented on. A link is matched against these, never fetched.
    class PostFinder
      def initialize(channel, graph: Omni::MetaGraphClient.new)
        @channel = channel
        @graph = graph
      end

      def recent
        (from_meta + from_comments).uniq { |post| post['post_id'] }.first(50)
      end

      # nil when the link names none of them.
      def by_link(link)
        wanted = canonical(link)
        return unless wanted

        number = facebook_number(link)
        recent.find { |post| canonical(post['permalink']) == wanted || (number && post['post_id'].end_with?("_#{number}")) } ||
          (number && facebook_post(number))
      end

      private

      def facebook? = @channel.channel_kind == 'facebook_comments'

      def from_meta
        token = @channel.credentials['page_access_token'].presence || @channel.credentials['access_token'].presence
        return [] unless token

        @graph.list_posts(account_external_id: @channel.external_account_id, access_token: token,
                          platform: facebook? ? 'facebook' : 'instagram')
      rescue Omni::MetaGraphClient::ApiError
        []
      end

      def from_comments
        rows = Omni::SocialComment.where(channel_config_id: @channel.id).recent.limit(500)
        rows.to_a.uniq(&:post_id).map do |comment|
          { 'post_id' => comment.post_id, 'permalink' => comment.permalink_url, 'text' => comment.body.to_s.truncate(80) }
        end
      end

      def canonical(link)
        uri = URI.parse(link.to_s.strip)
        return unless uri.is_a?(URI::HTTP) && uri.host

        ids = URI.decode_www_form(uri.query.to_s).to_h.slice('story_fbid', 'fbid', 'id', 'v').sort
        "#{uri.host.delete_prefix('www.').delete_prefix('m.')}#{uri.path.chomp('/')}?#{URI.encode_www_form(ids)}"
      rescue URI::InvalidURIError, ArgumentError
        nil
      end

      # facebook.com/<page>/posts/123, /videos/123, ?story_fbid=123: the post is "<page id>_123".
      def facebook_number(link)
        return unless facebook? && link.to_s.include?('facebook.com/')

        link.to_s[%r{(?:/posts/|/videos/|/reel/|[?&](?:story_fbid|fbid|v)=)(\d{5,})}, 1]
      end

      def facebook_post(number)
        { 'post_id' => "#{@channel.external_account_id}_#{number}", 'permalink' => nil, 'text' => '' }
      end
    end
  end
end
