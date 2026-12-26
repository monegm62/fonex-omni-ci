# frozen_string_literal: true

module Omni
  module Privacy
    # Reads messages in the order of their time, a part at a time and always on an index, however many there are.
    module Walk
      PART = 500

      module_function

      # `scope` must be narrowed by the first columns of an index that ends in created_at.
      def messages(scope)
        Enumerator.new do |out|
          last = nil
          loop do
            page = scope.reorder(:created_at, :id).limit(PART)
            page = page.where('messages.created_at >= ? AND (messages.created_at, messages.id) > (?, ?)', last.first, *last) if last
            rows = page.to_a
            rows.each { |row| out << row }
            break if rows.size < PART

            last = [rows.last.created_at, rows.last.id]
          end
        end
      end
    end
  end
end
