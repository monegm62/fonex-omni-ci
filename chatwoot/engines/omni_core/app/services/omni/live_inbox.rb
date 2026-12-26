# frozen_string_literal: true

module Omni
  # A live event carries the row of the list, so 200 open lists change without a request each.
  # ActionCableListener decides who gets an event (Omni::CollaboratorCable narrows it); this decides what people get.
  # Customers' sessions keep Chatwoot's own payloads.
  module LiveInbox
    ROW_EVENT = 'omni.inbox.row'
    # Conversation columns the counters and filters read.
    STATE = %w[status assignee_id assignee_agent_bot_id cached_label_list team_id status_changed_at last_activity_at].freeze
    WITH_ROW = [ROW_EVENT, 'message.created', 'conversation.created', 'conversation.updated', 'conversation.contact_changed',
                'omni.sla.changed'].freeze
    # The web app does nothing with these. A status change also sends conversation.updated.
    UNHEARD = %w[conversation.status_changed conversation.read conversation.typing_on conversation.typing_off
                 conversation.bot_handoff conversation.unread_count_changed conversation.mentioned
                 assignee.changed team.changed first.reply.created].freeze
    # Enough for a notification.
    PREVIEW = 300

    # What the listener knows of the event it is sending.
    class Context < ActiveSupport::CurrentAttributes
      attribute :change, :watching
    end

    module_function

    def install!
      ::ActionCableBroadcastJob.prepend(Delivery) unless ::ActionCableBroadcastJob.include?(Delivery)
      ActionCable::SubscriptionAdapter::Redis.include(ManyStreams) unless ActionCable::SubscriptionAdapter::Redis.include?(ManyStreams)
      ::Conversation.include(Omni::ConversationLiveConcern) unless ::Conversation.include?(Omni::ConversationLiveConcern)
      ::InboxMember.include(Omni::ListRightsConcern) unless ::InboxMember.include?(Omni::ListRightsConcern)
    end

    # The row changed and no Chatwoot event says so.
    def tell!(conversation)
      tokens = Omni::CollaboratorCable.without_collaborators(conversation.account_id, Omni::ConversationAudience.new(conversation).tokens)
      return if tokens.empty?

      ::ActionCableBroadcastJob.perform_later(
        tokens, ROW_EVENT, { account_id: conversation.account_id, id: conversation.id, conversation_id: conversation.display_id }
      )
    end

    # How the counters move: from `was` (nil: not counted yet) to `now`. nil when nothing they read changed.
    def change_of(conversation, created: false)
      before = conversation.omni_take_state_before
      return if before.nil? && !created

      now = conversation.attributes.slice(*STATE)
      was = created ? nil : reopened(before, now)
      return if was && counted(was) == counted(now)

      { was: was && state(was), now: state(settled(before, now)), at: Omni::InboxRows.micros(Time.current),
        gained: was ? gained(conversation, before) : [] }
    end

    def counted(values) = values.except('status_changed_at', 'last_activity_at')

    # A message that reopens a conversation moves its last activity first: it left the list with its status.
    def reopened(before, now)
      return before unless now['status'] == 'open' && before['status'] != 'open' && before['status_changed_at']

      before.merge('last_activity_at' => before['status_changed_at'])
    end

    # The line "resolved by" is written a moment later and counts as activity, so an old conversation is new in the list.
    def settled(before, now)
      return now if before.nil? || before['status'] == now['status']

      now.merge('last_activity_at' => [now['last_activity_at'], now['status_changed_at']].compact.max)
    end

    def state(values)
      { status: values['status'], assignee_id: values['assignee_id'], bot: values['assignee_agent_bot_id'].present?,
        labels: values['cached_label_list'].to_s.split(',').map(&:strip), activity_us: Omni::InboxRows.micros(values['last_activity_at']) }
    end

    # With "Filter by assigned workgroup" on: the people who could not open it before this change.
    def gained(conversation, before)
      now = Omni::ConversationAudience.new(conversation)
      return [] unless now.limited?

      former = conversation.dup.tap { |copy| copy.assign_attributes(before.slice('team_id', 'assignee_id')) }
      now.tokens - Omni::ConversationAudience.new(former).tokens
    end

    # What people get, and the conversation it was read from, if it was read.
    def payload(event_name, data)
      return [lean_update(data), nil] if event_name == 'message.updated'
      return [gone(data), nil] if event_name == Omni::CollaboratorCable::EVENT
      return [data, nil] unless WITH_ROW.include?(event_name)

      read_us = Omni::InboxRows.micros(Time.current)
      reading = Omni::LiveReading.of(data[:account_id])
      conversation = reading&.conversation(data[:conversation_id] || data[:id])
      return [data.slice(:account_id, :id, :conversation_id), nil] unless conversation

      rows = Omni::InboxRows.new(account: reading.account, serializer: reading.serializer)
      # As it was when it was made: the row of its first message is newer, whichever arrives first.
      fresh = event_name == 'conversation.created'
      read_us = Omni::InboxRows.micros(conversation.created_at) if fresh
      row = rows.call([conversation], read_us: read_us, fresh: fresh).first
      head = event_name == 'message.created' ? message(data, conversation, reading.serializer, rows.last_messages) : head(event_name, data)
      [head.merge(row: row), conversation]
    end

    # Who of the members is a person, and who of them may open the conversation as it is now: an event can wait in
    # the queue while the conversation, or the person, moves on. The rest are sessions of customers.
    def people_among(members, conversation)
      people = ::User.where(pubsub_token: members)
      return [people.pluck(:pubsub_token)] * 2 unless conversation

      may_open = ::User.arel_table[:id].in(Omni::ConversationAudience.new(conversation).users.select(:id).arel)
      found = people.pluck(:pubsub_token, may_open)
      allowed = found.filter_map { |token, allowed| token if allowed }
      [found.map(&:first), Omni::CollaboratorCable.without_collaborators(conversation.account_id, allowed)]
    end

    # The time tells an older copy of the row, still on its way, from a newer one.
    def gone(data)
      data[:conversation_id] && !data[:open_only] ? data.merge(at: Omni::InboxRows.micros(Time.current)) : data
    end

    def head(event_name, data)
      event_name.start_with?('omni.') ? data : data.slice(:account_id, :id)
    end

    def message(data, conversation, serializer, last_messages)
      last = last_messages[conversation.id]
      stored = last if last&.id == data[:id]
      stored ||= conversation.messages.find_by(id: data[:id])
      by_customer = stored && stored.sender_type == 'Contact' && stored.sender_id == conversation.contact_id
      stored.association(:sender).target = conversation.contact if by_customer
      data.slice(:account_id, :id, :conversation_id, :message_type, :private).merge(
        content: data[:content].to_s.truncate(PREVIEW), sender: { name: data.dig(:sender, :name) },
        message: stored && serializer.serialize_message(stored),
        last_event_id: last ? last.last_event_id : Omni::ConversationEvent.last_shown_id(conversation)
      )
    end

    def lean_update(data) = data.slice(:account_id, :id, :conversation_id, :content, :status, :content_attributes)

    # Prepended to ActionCableBroadcastJob.
    module Delivery
      def perform(members, event_name, data, **)
        change = data[:omni_change]
        data = data.except(:omni_change)
        people = members.present? ? tell_people(members, event_name, data, change) : []
        super(members.to_a - people, event_name, data, **)
      end

      private

      # Returns every person among the members, told or not.
      def tell_people(members, event_name, data, change)
        news, conversation = Omni::LiveInbox.payload(event_name, data) unless UNHEARD.include?(event_name)
        # Only a message goes to people and customers in one list.
        mixed = news.nil? || conversation || event_name.start_with?('message.')
        people, allowed = mixed ? Omni::LiveInbox.people_among(members, conversation) : [members, members]
        tell(allowed, event_name, news, change) if news
        people
      end

      def tell(people, event_name, data, change)
        return publish(people, event_name, data) unless change

        gained = people & change[:gained]
        change = change.except(:gained)
        publish(people - gained, event_name, data.merge(change: change))
        publish(gained, event_name, data.merge(change: change.merge(was: nil)))
      end

      # Written as JSON once, not once for each person.
      def publish(tokens, event_name, data)
        return if tokens.empty?

        text = ActiveSupport::JSON.encode({ event: event_name, data: data })
        streams = ActionCable.server.pubsub
        return streams.broadcast_many(tokens, text) if streams.respond_to?(:broadcast_many)

        tokens.each { |token| ActionCable.server.broadcast(token, text, coder: nil) }
      end
    end

    # Included in the Redis adapter of Action Cable: one journey to Redis for everybody.
    module ManyStreams
      def broadcast_many(channels, payload)
        redis_connection_for_broadcasts.pipelined do |redis|
          channels.each { |channel| redis.publish(channel_with_prefix(channel), payload) }
        end
      end
    end
  end
end
