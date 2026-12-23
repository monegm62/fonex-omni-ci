# frozen_string_literal: true

# Owner decision (wayfinder #22): each AI insight keeps the model's confidence (0-1) and the
# customer's sentence it rests on; a staff correction records who and when, and the nightly
# extraction never overwrites a corrected row.
class AddConfidenceEvidenceAndCorrectionToOmniConversationInsights < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.conversation_insights', :confidence, :decimal, precision: 4, scale: 3
    add_column 'omni.conversation_insights', :evidence, :text
    add_column 'omni.conversation_insights', :corrected_by_id, :bigint
    add_column 'omni.conversation_insights', :corrected_at, :datetime
    add_foreign_key 'omni.conversation_insights', 'public.users', column: :corrected_by_id, on_delete: :nullify
  end

  def down
    remove_foreign_key 'omni.conversation_insights', column: :corrected_by_id, if_exists: true
    remove_column 'omni.conversation_insights', :corrected_at, if_exists: true
    remove_column 'omni.conversation_insights', :corrected_by_id, if_exists: true
    remove_column 'omni.conversation_insights', :evidence, if_exists: true
    remove_column 'omni.conversation_insights', :confidence, if_exists: true
  end
end
