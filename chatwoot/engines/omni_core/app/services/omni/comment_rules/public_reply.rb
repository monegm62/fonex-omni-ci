# frozen_string_literal: true

module Omni
  module CommentRules
    # The line a rule posts under a comment, for everybody to see. Meta restricts a Page that posts
    # very often, and sooner when the text repeats; it publishes no number, so ours is careful.
    # https://transparency.meta.com/policies/community-standards/spam/
    module PublicReply
      PER_HOUR = 30
      MIN_WORDINGS = 5

      module_function

      # Takes one of the page's places for this run and picks the text; nil when the hour is full.
      def take(run)
        key = "omni:public_reply:#{run.channel_config_id}"
        ::Redis::Alfred.with do |conn|
          conn.zremrangebyscore(key, '-inf', 1.hour.ago.to_f)
          conn.zadd(key, Time.current.to_f, run.id)
          conn.expire(key, 1.hour.to_i)
          next conn.zrem(key, run.id) && nil if conn.zrank(key, run.id) >= PER_HOUR

          texts = run.comment_rule.public_replies
          text = (texts - [conn.get("#{key}:last")]).sample || texts.first
          conn.set("#{key}:last", text, ex: 1.day.to_i)
          text
        end
      end

      def different(texts)
        texts.uniq { |text| text.to_s.squish.downcase }.size
      end
    end
  end
end
