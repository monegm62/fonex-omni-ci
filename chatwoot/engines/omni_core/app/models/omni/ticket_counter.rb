# frozen_string_literal: true

module Omni
  class TicketCounter < ApplicationRecord
    self.table_name = 'omni.ticket_counters'
    self.primary_key = :account_id

    belongs_to :account, class_name: '::Account'

    # Allocates the next sequential ticket_number for an account under a PostgreSQL row lock.
    # Uses a nested SAVEPOINT (requires_new: true) when creating the initial counter row so a
    # concurrent RecordNotUnique never aborts an enclosing PostgreSQL transaction (🟠 6).
    def self.allocate_next!(account_id)
      ensure_counter_row!(account_id)
      counter = lock('FOR UPDATE').find(account_id)
      next_num = counter.last_number + 1
      counter.update!(last_number: next_num)
      next_num
    end

    def self.ensure_counter_row!(account_id)
      return if exists?(account_id: account_id)

      transaction(requires_new: true) do
        create!(account_id: account_id, last_number: 1000)
      end
    rescue ActiveRecord::RecordNotUnique
      nil
    end
  end
end
