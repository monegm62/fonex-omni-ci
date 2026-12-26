# frozen_string_literal: true

# "Highest priority" reads its page from the start of this index instead of sorting every conversation again.
class AddInboxPriorityOrderIndex < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  def change
    add_index :conversations, 'account_id, priority DESC NULLS LAST, last_activity_at DESC, id DESC',
              name: 'index_conversations_on_priority_order', algorithm: :concurrently, if_not_exists: true
  end
end
