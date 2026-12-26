# frozen_string_literal: true

module Omni
  # The place of a row in the conversation list. The next page is "the rows after this one" and not "the rows from
  # number 51", so rows that move between two pages are not doubled or left out, and a far page costs as much as a near one.
  class InboxCursor
    FORM = /\A(\d{1,16}),(\d{1,16}),(\d{1,16}),(\d?),(\d{0,16})\z/

    def self.of(conv, due_at: nil)
      [conv.id, Omni::InboxRows.micros(conv.created_at), Omni::InboxRows.micros(conv.last_activity_at),
       ::Conversation.priorities[conv.priority], Omni::InboxRows.micros(due_at)].join(',')
    end

    def initialize(text)
      parts = FORM.match(text.to_s)&.captures
      raise ArgumentError, 'after is not a place in the list' unless parts

      @id, created, activity, @priority, due = parts.map { |part| part.presence&.to_i }
      @created, @activity, @due = [created, activity, due].map { |us| us && Time.at(Rational(us, 1_000_000)).utc }
      @convs = ::Conversation.arel_table
    end

    # The same orders as Omni::InboxQueryService#apply_sort.
    def narrow(relation, sort)
      relation.where(
        case sort
        when 'newest_assigned' then older(:created_at, @created)
        when 'latest_message' then older(:last_activity_at, @activity)
        when 'highest_priority' then below_priority
        else newer
        end
      )
    end

    # Omni::InboxSlaQuery reads that order in two parts.
    def without_clock? = @due.nil?

    def narrow_without_clock(relation) = relation.where(newer)

    def narrow_with_clock(relation)
      due_at = Omni::SlaConversation.arel_table[:due_at]
      relation.where(due_at.gteq(@due)).where(due_at.gt(@due).or(newer))
    end

    private

    # "At most" comes first: with it the index on the time finds the start of the page.
    def older(column, time)
      @convs[column].lteq(time).and(@convs[column].lt(time).or(@convs[:id].lt(@id)))
    end

    def newer
      @convs[:created_at].gteq(@created).and(@convs[:created_at].gt(@created).or(@convs[:id].gt(@id)))
    end

    # Without a priority comes last.
    def below_priority
      same = @convs[:priority].eq(@priority).and(older(:last_activity_at, @activity))
      return same if @priority.nil?

      @convs[:priority].lt(@priority).or(@convs[:priority].eq(nil)).or(same)
    end
  end
end
