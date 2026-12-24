# frozen_string_literal: true

module Omni
  class SocialComment < ApplicationRecord
    self.table_name = 'omni.social_comments'

    PLATFORMS = %w[facebook instagram].freeze
    PRIVATE_REPLY_WINDOW = 7.days

    belongs_to :account, class_name: '::Account'
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig'
    belongs_to :conversation, class_name: '::Conversation'
    belongs_to :message, class_name: '::Message', optional: true

    validates :platform, presence: true, inclusion: { in: PLATFORMS }
    validates :post_id, presence: true
    validates :external_comment_id, presence: true, uniqueness: { scope: :channel_config_id }

    scope :active, -> { where(is_deleted: false) }
    scope :recent, -> { order(created_at: :desc) }

    def private_reply_allowed?
      dm_replied_at.nil? && commented_at > PRIVATE_REPLY_WINDOW.ago
    end

    # Meta's own comment time when the webhook carried one; never later than our ingest time.
    def commented_at
      meta = metadata['commented_at'].to_i
      meta.positive? ? [Time.zone.at(meta), created_at].min : created_at
    end
  end
end
