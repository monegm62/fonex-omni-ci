# frozen_string_literal: true

module Omni
  # Who has a conversation open right now, told by their browser (RoomChannel#look). Only used to send less:
  # who may open the conversation is decided by the audience of each event, never here.
  module ChatViewers
    # The channel says it again every minute.
    KEEP = 150.seconds

    module_function

    def key(conversation_id) = "omni:chat_viewers:#{conversation_id}"

    # tab: one browser tab, so closing one does not hide the other.
    def add(conversation_id, user_id, tab)
      ::Redis::Alfred.pipelined do |redis|
        redis.zadd(key(conversation_id), Time.current.to_i, "#{user_id}:#{tab}")
        redis.expire(key(conversation_id), KEEP.to_i)
      end
    end

    def remove(conversation_id, user_id, tab)
      ::Redis::Alfred.with { |redis| redis.zrem(key(conversation_id), "#{user_id}:#{tab}") }
    end

    def tokens(conversation_id)
      seen = ::Redis::Alfred.zrangebyscore(key(conversation_id), KEEP.ago.to_i, '+inf').map(&:to_i).uniq
      seen.empty? ? [] : ::User.where(id: seen).pluck(:pubsub_token)
    end
  end
end
