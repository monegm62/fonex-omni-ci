# frozen_string_literal: true

# Work order R7 B7: AI-extracted sales insight per conversation
# (classification/Type, abandoned-order root cause, lead score, sales
# value mentioned in the conversation). The nightly LLM extraction that
# fills this table lands in Phase 7 (docs/questions.md Q-SALES-AI);
# until then the Sales Insights dashboard reads it UNION sales_orders.
class CreateOmniConversationInsights < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.conversation_insights' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.string :classification, null: false
      t.string :root_cause
      t.integer :lead_score
      t.bigint :sales_value_cents
      t.string :currency
      t.datetime :extracted_at, null: false
      t.timestamps
    end

    add_index 'omni.conversation_insights', %i[account_id conversation_id],
              unique: true, name: 'idx_omni_conv_insights_account_conversation'
    add_index 'omni.conversation_insights', %i[account_id extracted_at],
              name: 'idx_omni_conv_insights_account_extracted_at'
    add_index 'omni.conversation_insights', %i[account_id classification],
              name: 'idx_omni_conv_insights_account_classification'

    add_foreign_key 'omni.conversation_insights', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.conversation_insights', 'public.conversations', column: :conversation_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.conversation_insights', if_exists: true
  end
end
