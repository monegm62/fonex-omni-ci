# frozen_string_literal: true

class AddSendRestrictionsToOmniCampaigns < ActiveRecord::Migration[7.0]
  def change
    # What Meta restricted, kept apart from connection_status, which a template sync resets.
    add_column 'omni.channel_configs', :restriction_reason, :string
    add_column 'omni.channel_configs', :restricted_at, :datetime
    add_column 'omni.channel_configs', :restricted_until, :datetime
    add_column 'omni.channel_configs', :utility_restricted_at, :datetime

    add_column 'omni.campaigns', :no_answer_streak, :integer, null: false, default: 0
  end
end
