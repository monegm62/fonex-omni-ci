# frozen_string_literal: true

module Omni
  module PublicApi
    # One page of a list, by id: the next page starts after the last id, so a page costs the same at any
    # depth and new records never move the others. There is no total: counting would read the whole table.
    class Page
      DEFAULT_LIMIT = 25
      MAX_LIMIT = 100

      attr_reader :relation

      def initialize(relation, options)
        @limit = (options['limit'] || DEFAULT_LIMIT).clamp(1, MAX_LIMIT)
        ascending = options['order'] == 'asc'
        # Not `id` alone: PostgreSQL would like to walk the primary key, past every newer row of the other
        # companies. Only the indexes that start with the company are on `id + 0`.
        id = Arel::Nodes::Addition.new(relation.arel_table[:id], Arel.sql('0'))
        relation = relation.where(ascending ? id.gt(after(options['cursor'])) : id.lt(after(options['cursor']))) if options['cursor']
        @relation = relation.reorder(ascending ? id.asc : id.desc).limit(@limit + 1)
      end

      def records
        found.first(@limit)
      end

      def next_cursor
        Base64.urlsafe_encode64("id:#{records.last.id}", padding: false) if found.size > @limit
      end

      private

      def found
        @found ||= relation.to_a
      end

      # A made-up cursor only names another place in the caller's own list.
      def after(cursor)
        Base64.urlsafe_decode64(cursor)[/\Aid:(\d{1,18})\z/, 1]&.to_i || raise(ArgumentError)
      rescue ArgumentError
        raise Error.invalid('cursor', 'invalid')
      end
    end
  end
end
