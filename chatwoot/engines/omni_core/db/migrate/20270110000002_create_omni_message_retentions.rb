# frozen_string_literal: true

# How long each company keeps its messages, and how far the nightly clean-up came. A company without a row keeps
# them for the default time. Nothing is deleted until the installation owner turns it on (message_cleanup_on_at).
class CreateOmniMessageRetentions < ActiveRecord::Migration[7.1]
  def up
    create_table 'omni.message_retentions' do |t|
      t.references :account, null: false, index: { unique: true }, foreign_key: { to_table: :accounts, on_delete: :cascade }
      t.integer :months, null: false, default: 24 # 0: no limit
      t.integer :pending_months # a shorter time that starts later
      t.datetime :pending_at
      t.bigint :changed_by_user_id
      # The walk of one night: which one, with which settings, how far, what it found.
      t.date :walk_night
      t.integer :walk_months
      t.boolean :walk_deletes, null: false, default: false
      t.datetime :walk_at
      t.bigint :walk_id
      t.bigint :walk_found, null: false, default: 0
      t.date :walked_night
      t.date :failed_night # the last night it could not go on; empty once a night ended well
      t.bigint :found
      t.datetime :found_at
      t.bigint :deleted_total, null: false, default: 0
      t.timestamps
    end

    # Files whose message is deleted already. A row stays until the storage gave the file up.
    create_table 'omni.left_files', id: false do |t|
      t.bigint :blob_id, null: false, primary_key: true
      t.integer :account_id, null: false
      t.integer :attempts, null: false, default: 0
      t.datetime :created_at, null: false
    end
    add_index 'omni.left_files', :account_id, name: 'idx_omni_left_files_account'

    # The survey messages that were deleted: the CSAT report still counts them, with the same filters.
    create_table 'omni.past_surveys', id: false do |t|
      t.bigint :message_id, null: false, primary_key: true
      t.integer :account_id, null: false
      t.integer :inbox_id, null: false
      t.bigint :conversation_id, null: false
      t.datetime :created_at, null: false, precision: nil
    end
    add_index 'omni.past_surveys', %i[account_id created_at], name: 'idx_omni_past_surveys_account_created'

    add_column 'omni.installation', :message_cleanup_on_at, :datetime
    add_column 'omni.installation', :message_cleanup_by_user_id, :bigint
    # Two of a hundred rows, not twenty: otherwise the space of deleted messages waits for months.
    execute('ALTER TABLE public.messages SET (autovacuum_vacuum_scale_factor = 0.02)')
  end

  def down
    execute('ALTER TABLE public.messages RESET (autovacuum_vacuum_scale_factor)')
    remove_column 'omni.installation', :message_cleanup_by_user_id
    remove_column 'omni.installation', :message_cleanup_on_at
    drop_table 'omni.past_surveys'
    drop_table 'omni.left_files'
    drop_table 'omni.message_retentions'
  end
end
