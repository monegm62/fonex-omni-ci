# frozen_string_literal: true

module Omni
  # What a rule did with one comment: the queue, the once-only key and the list the Admin reads.
  class CommentRuleRun < ApplicationRecord
    self.table_name = 'omni.comment_rule_runs'

    STATUSES = %w[queued sending sent skipped failed].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :comment_rule, class_name: 'Omni::CommentRule', optional: true
    belongs_to :channel_config, class_name: 'Omni::ChannelConfig'
    belongs_to :social_comment, class_name: 'Omni::SocialComment'

    validates :status, inclusion: { in: STATUSES }

    def finish!(status, reason = nil, code: nil)
      update!(status: status, reason: reason, meta_code: code, sent_at: (status == 'sent' ? Time.current : sent_at))
    end
  end
end
