# frozen_string_literal: true

class AddDispatchColumnsToOmniCampaignsAndRecipients < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.campaigns', :request_fingerprint, :string
    add_column 'omni.campaigns', :unknown_error_code, :string
    add_column 'omni.campaigns', :unknown_error_streak, :integer, null: false, default: 0
    add_column 'omni.campaigns', :budget_fallback_used, :boolean, null: false, default: false
    add_column 'omni.campaigns', :data_purged_at, :datetime

    add_column 'omni.campaign_recipients', :next_attempt_at, :datetime
    add_index 'omni.campaign_recipients', %i[campaign_id status next_attempt_at],
              name: 'idx_omni_camp_rec_claim'
  end

  def down
    remove_index 'omni.campaign_recipients', name: 'idx_omni_camp_rec_claim', if_exists: true
    remove_column 'omni.campaign_recipients', :next_attempt_at, if_exists: true

    remove_column 'omni.campaigns', :data_purged_at, if_exists: true
    remove_column 'omni.campaigns', :budget_fallback_used, if_exists: true
    remove_column 'omni.campaigns', :unknown_error_streak, if_exists: true
    remove_column 'omni.campaigns', :unknown_error_code, if_exists: true
    remove_column 'omni.campaigns', :request_fingerprint, if_exists: true
  end
end
