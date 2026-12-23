# frozen_string_literal: true

class AddMonitorResolvedIndexToConversations < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  def up
    add_index 'public.conversations',
              %i[account_id status status_changed_at],
              name: 'idx_omni_conv_acct_status_changed_at',
              algorithm: :concurrently,
              if_not_exists: true
  end

  def down
    remove_index 'public.conversations',
                 name: 'idx_omni_conv_acct_status_changed_at',
                 algorithm: :concurrently,
                 if_exists: true
  end
end
