# frozen_string_literal: true

module Omni
  # A post or an ad that people commented on. Its text, picture and link are what Meta sent, so untrusted;
  # the server fetches none of the links.
  class SocialPost < ApplicationRecord
    self.table_name = 'omni.social_posts'

    # What Meta did not give is asked for again after this, with the next comment.
    ASK_AGAIN = 6.hours
    # Meta's links to pictures stop working after some days.
    PICTURE_LASTS = 3.days

    belongs_to :account, class_name: '::Account'
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig'

    validates :post_id, presence: true, length: { maximum: 255 }

    # A mute with an end is over by itself: nothing has to run for it.
    scope :muted, -> { where.not(muted_at: nil).where('muted_until IS NULL OR muted_until > ?', Time.current) }

    def self.for(channel, post_id)
      find_or_create_by!(channel_config_id: channel.id, post_id: post_id.to_s) { |post| post.account_id = channel.account_id }
    end

    # The post of the newest comment in a conversation, or nil.
    def self.of_conversation(conversation)
      comment = Omni::SocialComment.where(account_id: conversation.account_id, conversation_id: conversation.id).recent.first
      comment && find_or_initialize_by(account_id: comment.account_id, channel_config_id: comment.channel_config_id,
                                       post_id: comment.post_id)
    end

    def muted?
      muted_at.present? && (muted_until.nil? || muted_until.future?)
    end

    def as_card
      { post_id: post_id, url: permalink, body: body, image_url: image_url, ad_id: ad_id, ad_title: ad_title,
        muted: muted?, muted_until: (muted_until&.iso8601 if muted?) }
    end
  end
end
