# frozen_string_literal: true

module Omni
  # A comment deleted or hidden on the platform, and the echo of a reply we posted ourselves.
  module MetaCommentState
    CHANGES = { 'remove' => { is_deleted: true }, 'hide' => { is_hidden: true }, 'unhide' => { is_hidden: false } }.freeze

    module_function

    def event(page_id, value)
      { event_kind: 'comment_state', channel_kind: 'facebook_comments', external_account_id: page_id,
        external_comment_id: value['comment_id'].to_s, verb: value['verb'] }
    end

    def apply!(channel_config, event)
      Omni::SocialComment.where(channel_config_id: channel_config.id, external_comment_id: event[:external_comment_id])
                         .find_each { |comment| comment.update!(CHANGES.fetch(event[:verb].to_s)) }
    end

    def own_reply?(channel_config, event)
      event[:commenter_id].to_s == channel_config.external_account_id.to_s &&
        ::Message.exists?(inbox_id: channel_config.inbox_id, message_type: :outgoing, source_id: event[:external_comment_id])
    end

    # Meta delivers again a comment whose writer was erased.
    def erased?(channel_config, event)
      Omni::Privacy::ErasedSource.repeat?(channel_config.inbox_id, event[:external_comment_id])
    end
  end
end
