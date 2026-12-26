# frozen_string_literal: true

require 'openssl'

module Omni
  class MetaCommentsWebhookService
    MEDIA_HOSTS = %w[fbcdn.net facebook.com fbsbx.com cdninstagram.com].freeze
    MEDIA_URL_MAX = 2048

    class << self
      def valid_signature?(raw_body:, signature_header:, app_secret:)
        return false if signature_header.blank? || app_secret.blank?

        provided = signature_header.to_s.strip
        return false unless provided.start_with?('sha256=')

        expected = "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', app_secret.to_s, raw_body.to_s)}"
        return false unless expected.bytesize == provided.bytesize

        ActiveSupport::SecurityUtils.secure_compare(expected, provided)
      end

      def extract_events(payload)
        return [] unless payload.is_a?(Hash)

        object_type = payload['object'].to_s
        Array(payload['entry']).flat_map { |entry| extract_entry_events(object_type, entry) }
      end

      private

      def extract_entry_events(object_type, entry)
        external_account_id = entry['id'].to_s
        Array(entry['changes']).filter_map do |change|
          event = if object_type == 'page' && change['field'] == 'feed'
                    parse_facebook_change(external_account_id, change['value'])
                  elsif object_type == 'instagram' && change['field'] == 'comments'
                    parse_instagram_change(external_account_id, change['value'])
                  end
          next event if event && event[:event_kind] == 'comment_state'

          # Facebook puts `created_time` on the comment; Instagram only dates the entry.
          event&.merge(commented_at: change.dig('value', 'created_time') || entry['time'], ad: Omni::SocialPostContent.ad_of(change))
        end
      end

      def parse_facebook_change(page_id, val)
        return nil unless val.is_a?(Hash) && val['item'] == 'comment'
        return Omni::MetaCommentState.event(page_id, val) if %w[remove hide unhide].include?(val['verb'])

        {
          channel_kind: 'facebook_comments',
          platform: 'facebook',
          external_account_id: page_id,
          post_id: val['post_id'].to_s,
          external_comment_id: val['comment_id'].to_s,
          parent_comment_id: val['parent_id'].presence,
          commenter_id: val.dig('from', 'id').to_s,
          commenter_name: val.dig('from', 'name').presence || 'Facebook User',
          body: val['message'].to_s,
          permalink_url: val['permalink_url'].presence,
          media: comment_media(val)
        }
      end

      # Facebook sends the media of a photo or video comment inside the feed
      # change. Instagram comment webhooks carry text only, so an Instagram
      # comment without text still falls back to the placeholder.
      def comment_media(val)
        return { file_type: :image, url: val['photo'].to_s } if provider_media_url?(val['photo'])
        return { file_type: :video, url: val['video'].to_s } if provider_media_url?(val['video'])

        nil
      end

      # Only https links to the provider's own media hosts are kept, and only
      # when they fit the attachment URL column: the agents' browsers load
      # this URL, and an over-long one would make the whole comment fail.
      def provider_media_url?(raw)
        url = raw.to_s
        return false unless url.start_with?('https://') && url.length <= MEDIA_URL_MAX

        host = URI.parse(url).host.to_s.downcase
        MEDIA_HOSTS.any? { |allowed| host == allowed || host.end_with?(".#{allowed}") }
      rescue URI::InvalidURIError
        false
      end

      def parse_instagram_change(ig_id, val)
        # Meta's pages name it both ways.
        return nil unless val.is_a?(Hash) && (id = val.values_at('id', 'comment_id').find(&:present?))

        {
          channel_kind: 'instagram_comments',
          platform: 'instagram',
          external_account_id: ig_id,
          post_id: val.dig('media', 'id').presence || val['media_id'].to_s,
          external_comment_id: id.to_s,
          parent_comment_id: val['parent_id'].presence,
          commenter_id: val.dig('from', 'id').to_s,
          commenter_name: val.dig('from', 'username').presence || 'Instagram User',
          body: val['text'].to_s,
          permalink_url: nil
        }
      end
    end

    # nil for a comment of the Page or account itself.
    def ingest!(channel_config:, event:)
      return if Omni::MetaCommentState.own_comment?(channel_config, event) || Omni::MetaCommentState.erased?(channel_config, event)

      ActiveRecord::Base.transaction do
        # Two comments from the same person can be ingested by two workers at once.
        # Serialize per commenter so the second worker sees the first one's contact
        # and open conversation instead of creating a second of each.
        lock_commenter!(channel_config, event)
        existing = Omni::SocialComment.find_by(channel_config_id: channel_config.id, external_comment_id: event[:external_comment_id])
        next existing if existing

        contact_inbox = find_or_create_contact_inbox!(channel_config, event)
        conversation = find_or_create_conversation!(channel_config, contact_inbox, event)
        message = create_incoming_message!(channel_config, conversation, contact_inbox.contact, event)
        create_social_comment!(channel_config, conversation, message, event)
      end
    end

    private

    def commenter_source_id(event)
      "#{event[:platform]}:#{event[:commenter_id].presence || event[:external_comment_id]}"
    end

    # Transaction-scoped Postgres advisory lock, released on commit or rollback.
    def lock_commenter!(channel_config, event)
      key = "omni:social_commenter:#{channel_config.inbox_id}:#{commenter_source_id(event)}"
      sql = ActiveRecord::Base.sanitize_sql_array(['SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', key])
      ActiveRecord::Base.connection.execute(sql)
    end

    def find_or_create_contact_inbox!(channel_config, event)
      source_id = commenter_source_id(event)
      existing = ::ContactInbox.find_by(inbox_id: channel_config.inbox_id, source_id: source_id)
      return existing if existing

      contact = ::Contact.create!(
        account: channel_config.account,
        name: event[:commenter_name].presence || 'Social Commenter',
        identifier: source_id
      )
      ::ContactInbox.create!(contact: contact, inbox: channel_config.inbox, source_id: source_id)
    end

    def find_or_create_conversation!(channel_config, contact_inbox, event)
      existing = ::Conversation.where(
        account_id: channel_config.account_id,
        inbox_id: channel_config.inbox_id,
        contact_inbox_id: contact_inbox.id,
        status: :open
      ).order(created_at: :desc).first
      return existing if existing

      ::Conversation.create!(
        account: channel_config.account,
        inbox: channel_config.inbox,
        contact: contact_inbox.contact,
        contact_inbox: contact_inbox,
        additional_attributes: {
          'social_platform' => event[:platform],
          'post_id' => event[:post_id],
          'channel_tag' => channel_config.tag
        }
      )
    end

    # A comment can be a photo or a video with no text (field feedback
    # A6). The media is kept as an attachment pointing at the provider URL;
    # the text placeholder is used only when there is neither text nor media.
    def create_incoming_message!(channel_config, conversation, contact, event)
      media = event[:media]
      message = ::Message.new(
        account: channel_config.account, inbox: channel_config.inbox, conversation: conversation,
        sender: contact, message_type: :incoming,
        content: event[:body].presence || (media ? nil : '[Comment]'),
        source_id: event[:external_comment_id],
        content_attributes: {
          'social_comment' => true, 'platform' => event[:platform],
          'post_id' => event[:post_id], 'external_comment_id' => event[:external_comment_id]
        }
      )
      message.attachments.new(account_id: message.account_id, file_type: media[:file_type], external_url: media[:url]) if media
      message.save!
      message
    end

    def create_social_comment!(channel_config, conversation, message, event)
      Omni::SocialComment.create!(
        account: channel_config.account,
        channel_config: channel_config,
        conversation: conversation,
        message: message,
        platform: event[:platform],
        post_id: event[:post_id].presence || 'unknown-post',
        external_comment_id: event[:external_comment_id],
        parent_comment_id: event[:parent_comment_id],
        commenter_id: event[:commenter_id],
        commenter_name: event[:commenter_name],
        body: event[:body],
        permalink_url: event[:permalink_url],
        metadata: { 'commented_at' => event[:commented_at] }.compact
      )
    end
  end
end
