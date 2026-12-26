# frozen_string_literal: true

# When an admin resumed a campaign that was paused for a bad list: only later results count again.
class AddEarlyStopFromToOmniCampaigns < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.campaigns', :early_stop_from, :datetime
  end
end
