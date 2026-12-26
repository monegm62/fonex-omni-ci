# frozen_string_literal: true

# The person asked for no message at all, not only for no offers. Older rows keep the meaning they had.
class AddAllMessagesToOmniCampaignOptOuts < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.campaign_opt_outs', :all_messages, :boolean, default: false, null: false
  end
end
