# frozen_string_literal: true

module Omni
  module CommentRules
    # Meta allows 750 private replies to comments an hour per account; we stay below it, and
    # spread a viral post over minutes. What does not fit waits in the queue.
    module PageRate
      module_function

      def per_hour = ENV.fetch('OMNI_COMMENT_DM_PER_HOUR', 700).to_i.clamp(1, 750)
      def per_minute = ENV.fetch('OMNI_COMMENT_DM_PER_MINUTE', 20).to_i.clamp(1, 750)

      # nil when a send is allowed now, else seconds to wait.
      def wait_for(run)
        sent = Omni::CommentRuleRun.where(channel_config_id: run.channel_config_id)
        full = [[1.hour, per_hour], [1.minute, per_minute]].find do |span, limit|
          sent.where(attempted_at: span.ago..).count >= limit
        end
        return unless full

        span, limit = full
        oldest = sent.where(attempted_at: span.ago..).minimum(:attempted_at)
        free_in = (oldest + span - Time.current).ceil.clamp(1, span.to_i)
        ahead = sent.where(status: 'queued').where(Omni::CommentRuleRun.arel_table[:id].lt(run.id)).count
        free_in + ((ahead / limit) * span.to_i)
      end
    end
  end
end
