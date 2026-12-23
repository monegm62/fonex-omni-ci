# frozen_string_literal: true

class CreateOmniConversationEvents < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.conversation_events' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :actor_user_id
      t.string :event_type, null: false
      t.string :summary, null: false
      t.jsonb :metadata, null: false, default: {}
      t.datetime :occurred_at, null: false
      t.datetime :created_at, null: false
    end

    add_index 'omni.conversation_events', %i[account_id conversation_id occurred_at],
              name: 'idx_omni_conv_events_conv_time'
    add_index 'omni.conversation_events', %i[account_id event_type occurred_at],
              name: 'idx_omni_conv_events_type_time'

    add_foreign_key 'omni.conversation_events', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.conversation_events', 'public.conversations', column: :conversation_id, on_delete: :cascade
    add_foreign_key 'omni.conversation_events', 'public.users', column: :actor_user_id, on_delete: :nullify
  end

  def down
    drop_table 'omni.conversation_events', if_exists: true
  end
end
