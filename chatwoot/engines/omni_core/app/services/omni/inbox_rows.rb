# frozen_string_literal: true

module Omni
  # The rows of the conversation list, the same for the list request and for a live event.
  class InboxRows
    PARTS = [:contact, :assignee, :omni_ad_referral, :omni_sentiment, { inbox: :channel }].freeze

    # { conversation id => its last message }, after #call.
    attr_reader :last_messages

    def self.micros(time) = time && (time.to_r * 1_000_000).to_i

    def initialize(account:, serializer: nil)
      @account = account
      @serializer = serializer || Omni::InboxSerializer.new(account: account, user: nil, role: nil)
    end

    # read_us: when the conversations were read from the database. Of two copies of a row the later one counts.
    # fresh: just made, their messages come with events of their own.
    def call(conversations, read_us:, fresh: false)
      @last_messages = read_last_messages(fresh ? [] : conversations.map(&:id))
      slas = @serializer.sla_by_id(conversations)
      conversations.map do |conv|
        last = @last_messages[conv.id]
        conv.omni_last_incoming = last if last&.incoming?
        @serializer.serialize_summary(conv, last_msg: last, unread_count: last&.unread_count, sentiment: conv.omni_sentiment,
                                            sla: slas[conv.id])
                   .merge(read_us: read_us, activity_us: self.class.micros(conv.last_activity_at),
                          cursor: Omni::InboxCursor.of(conv, due_at: slas[conv.id]&.due_at))
      end
    end

    private

    # One short walk down the index for each conversation, however long it is, with its unread messages
    # and the newest line of its history (Omni::ConversationEvent.last_shown_id).
    LAST_OF_EACH = <<~SQL.squish
      SELECT last.*, (
        SELECT COUNT(*) FROM messages unread
        WHERE unread.conversation_id = conversations.id AND unread.account_id = :account_id AND unread.message_type = :incoming
          AND (conversations.agent_last_seen_at IS NULL OR unread.created_at > conversations.agent_last_seen_at)
      ) AS unread_count, (
        SELECT MAX(id) FROM omni.conversation_events
        WHERE conversation_id = conversations.id AND account_id = :account_id AND event_type <> 'automation_dispatch'
      ) AS last_event_id
      FROM conversations
      CROSS JOIN LATERAL (
        SELECT * FROM messages
        WHERE conversation_id = conversations.id AND account_id = :account_id AND message_type <> :activity
        ORDER BY created_at DESC, id DESC LIMIT 1
      ) last
      WHERE conversations.id IN (:ids)
    SQL
    private_constant :LAST_OF_EACH

    def read_last_messages(ids)
      return {} if ids.empty?

      wanted = { ids: ids, account_id: @account.id, **::Message.message_types.symbolize_keys.slice(:activity, :incoming) }
      found = ::Message.find_by_sql([LAST_OF_EACH, wanted])
      ActiveRecord::Associations::Preloader.new(records: found, associations: :attachments).call
      found.index_by(&:conversation_id)
    end
  end
end
