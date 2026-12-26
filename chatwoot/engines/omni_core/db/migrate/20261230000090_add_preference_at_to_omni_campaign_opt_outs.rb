# frozen_string_literal: true

# When the customer chose "stop" in WhatsApp, so an older "resume" delivered late cannot remove a newer stop.
class AddPreferenceAtToOmniCampaignOptOuts < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.campaign_opt_outs', :preference_at, :datetime
  end
end
