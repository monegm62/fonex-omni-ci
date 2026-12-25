# frozen_string_literal: true

# Unified Inbox list and scope counts filter on
# `last_activity_at >= cutoff OR status = open` per account; with this index
# Postgres can BitmapOr it with the (account_id, status, ...) indexes instead
# of scanning the account's whole history (old-phases review 2).
class AddInboxHistoryWindowIndexToConversations < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  def up
    add_index 'public.conversations',
              %i[account_id last_activity_at],
              name: 'idx_omni_conv_acct_last_activity_at',
              algorithm: :concurrently,
              if_not_exists: true
  end

  def down
    remove_index 'public.conversations',
                 name: 'idx_omni_conv_acct_last_activity_at',
                 algorithm: :concurrently,
                 if_exists: true
  end
end
