# frozen_string_literal: true

# One row per company and UTC day, written only by Omni::CompanyUsageRollupJob. The owner's list
# reads these, so opening it never counts conversations or AI runs.
class CreateOmniCompanyDailyUsage < ActiveRecord::Migration[7.0]
  def change
    create_table 'omni.company_daily_usage', primary_key: %i[account_id day] do |t|
      t.bigint :account_id, null: false
      t.date :day, null: false
      t.integer :conversations, null: false, default: 0
      t.bigint :ai_cost_microcents
    end
    add_index 'omni.company_daily_usage', :day, name: 'idx_omni_company_daily_usage_day'
  end
end
