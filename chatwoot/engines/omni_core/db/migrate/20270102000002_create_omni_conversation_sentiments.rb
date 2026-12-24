# frozen_string_literal: true

# Phase 11 quality (Q3): customer sentiment per conversation with optional human override.
class CreateOmniConversationSentiments < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.conversation_sentiments' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.string :ai_sentiment, limit: 20
      t.bigint :ai_message_id
      t.jsonb :evidence_message_ids, null: false, default: []
      t.string :human_sentiment, limit: 20
      t.bigint :human_user_id
      t.datetime :human_updated_at
      t.bigint :override_after_message_id
      t.timestamps
    end
    add_index 'omni.conversation_sentiments', %i[account_id conversation_id],
              unique: true, name: 'ux_omni_conversation_sentiments_conv'
  end

  def down
    drop_table 'omni.conversation_sentiments', if_exists: true
  end
end
