# frozen_string_literal: true

module Omni
  # What nearly every live event of a company reads and nobody changes every second: its settings, channels,
  # workgroups and labels. Each process keeps them for some seconds. Never who may see what.
  class LiveReading
    KEEP = 5.seconds
    @kept = Concurrent::Map.new

    # nil: the company is gone.
    def self.of(account_id)
      reading = @kept[account_id]
      return reading if reading&.fresh?

      @kept.clear if @kept.size > 1_000
      account = ::Account.find_by(id: account_id)
      account && new(account).tap { |fresh| @kept[account_id] = fresh }
    end

    attr_reader :account, :serializer

    def initialize(account)
      @account = account
      @serializer = Omni::InboxSerializer.new(account: @account, user: nil, role: nil)
      @inboxes = Concurrent::Map.new
      @read_at = Time.current
    end

    def fresh? = @read_at > KEEP.ago

    # One statement for the conversation and all that belongs to it alone.
    def conversation(display_id)
      ::Conversation.eager_load(:contact, :assignee, :omni_ad_referral, :omni_sentiment)
                    .find_by(account_id: @account.id, display_id: display_id)
                    &.tap do |conversation|
        conversation.association(:account).target = @account
        conversation.association(:inbox).target = inbox(conversation.inbox_id)
      end
    end

    private

    def inbox(id)
      @inboxes[id] ||= ::Inbox.includes(:channel).find(id)
    end
  end
end
