# frozen_string_literal: true

module Omni
  module Privacy
    # The person's name inside texts the product wrote: "Mona transferred to ...", system lines in a conversation,
    # and mentions in notes. What people wrote themselves stays as it is.
    class UserTexts
      # Conversations in one statement: each can have thousands of messages, and a statement may take 14 seconds.
      PART = 100

      def initialize(request, pace)
        @account_id = request.account_id
        @user_id = request.subject_id
        @pace = pace
        @pseudonym = Omni::Privacy.pseudonym('user', @user_id, request.account)
        @names = request.subject_data['names'].to_a
        @scrubber = Scrubber.new(names: @names, pseudonym: @pseudonym, numbers: false)
      end

      # Three walks over what the person did, each on an index, with one cursor: "<walk>:<position>".
      def call
        @pace.each_walk(%w[events messages conversations]) { |walk, position| send(walk, position) }
      end

      private

      def events(position)
        mine = Omni::ConversationEvent.where(actor_user_id: @user_id, account_id: @account_id)
        mine.where('id > ?', position.to_i).find_in_batches(batch_size: PART) do |rows|
          clean(rows.map(&:conversation_id).uniq)
          @pace.tick("events:#{rows.last.id}")
        end
      end

      # By time, because the index is by sender and time.
      def messages(position)
        time, id = position.to_s.split('|')
        loop do
          rows = sent_after(time, id).limit(PART).pluck(:id, :created_at, :conversation_id)
          break if rows.empty?

          clean(rows.map(&:last).uniq)
          id = rows.last.first
          time = rows.last.second.utc.iso8601(6)
          @pace.tick("messages:#{time}|#{id}")
        end
      end

      def sent_after(time, id)
        mine = ::Message.unscoped.where(sender_type: 'User', sender_id: @user_id, account_id: @account_id).order(:created_at, :id)
        time ? mine.where('created_at >= ? AND (created_at, id) > (?, ?)', time, time, id) : mine
      end

      # Assigned to them or mentioning them, without a word of theirs.
      def conversations(position)
        [::Conversation.where(account_id: @account_id, assignee_id: @user_id).pluck(:id),
         ::Mention.where(account_id: @account_id, user_id: @user_id).pluck(:conversation_id)]
          .flatten.uniq.sort.select { |id| id > position.to_i }.each_slice(PART) do |ids|
          clean(ids)
          @pace.tick("conversations:#{ids.last}")
        end
      end

      def clean(conversation_ids)
        return if @names.empty?

        with_name(their_events(conversation_ids), 'summary').find_each do |event|
          event.update_columns(summary: @scrubber.text(event.summary).truncate(255))
        end
        lines = ::Message.unscoped.where(account_id: @account_id, conversation_id: conversation_ids)
        unless namesake?
          with_name(lines.where(message_type: :activity), 'content').find_each { |line| rewrite(line, @scrubber.text(line.content)) }
        end
        lines.where(private: true).where('content LIKE ?', "%#{mention_address}%").find_each do |note|
          rewrite(note, note.content.gsub(mention, "[@#{@pseudonym}](#{mention_address})"))
        end
      end

      def their_events(conversation_ids)
        Omni::ConversationEvent.where(account_id: @account_id, conversation_id: conversation_ids).where(
          "actor_user_id = :id OR metadata ->> 'to_user_id' = :text OR metadata ->> 'user_id' = :text", id: @user_id, text: @user_id.to_s
        )
      end

      # A system line names nobody by id. With two people of one name it stays: it may be about the other.
      def namesake?
        return @namesake if defined?(@namesake)

        members = Omni::WorkspaceMembership.where(account_id: @account_id).where.not(user_id: @user_id).select(:user_id)
        @namesake = ::User.where(id: members).exists?(name: @names)
      end

      def rewrite(message, text)
        message.update_columns(content: text, processed_message_content: text)
      end

      def with_name(scope, column)
        @names.map { |name| scope.where("#{column} ILIKE ?", "%#{::Message.sanitize_sql_like(name)}%") }.reduce(:or)
      end

      def mention
        /\[@[^\]]*\]\(#{Regexp.escape(mention_address)}[^)]*\)/
      end

      def mention_address
        "mention://user/#{@user_id}/"
      end
    end
  end
end
