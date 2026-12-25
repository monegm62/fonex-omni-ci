# frozen_string_literal: true

# The order the report reads and the daily clean-up keeps searches in.
class AddOmniHelpMissesSortIndex < ActiveRecord::Migration[7.0]
  def change
    add_index 'omni.help_search_misses', %i[account_id hits last_at],
              order: { hits: :desc, last_at: :desc }, name: 'idx_omni_help_misses_top'
  end
end
