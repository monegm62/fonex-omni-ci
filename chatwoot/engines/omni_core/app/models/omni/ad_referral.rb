# frozen_string_literal: true

module Omni
  # The ad (or post, or link) a conversation started from, as Meta sent it with the first
  # message. Titles, links and pictures are the ad's, so untrusted; the server fetches none.
  class AdReferral < ApplicationRecord
    self.table_name = 'omni.ad_referrals'

    belongs_to :account, class_name: '::Account'
    belongs_to :conversation, class_name: '::Conversation'

    # The inbox's "From ads" filter.
    def self.narrow(conversations, account_id, wanted)
      return conversations unless ActiveModel::Type::Boolean.new.cast(wanted)

      conversations.where(id: where(account_id: account_id).select(:conversation_id))
    end

    # The click id identifies the person's click: it never leaves the database.
    def as_card
      { message_id: message_id, platform: platform, source_type: source_type, ad_id: source_id, title: headline,
        body: body, url: source_url, image_url: image_url, video_url: video_url, ref: ref,
        received_at: received_at.iso8601 }
    end
  end
end
