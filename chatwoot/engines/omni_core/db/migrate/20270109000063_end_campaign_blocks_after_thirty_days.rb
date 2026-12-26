# frozen_string_literal: true

# 130403 says that the company blocked the customer, not the other way round. These rows had no end.
class EndCampaignBlocksAfterThirtyDays < ActiveRecord::Migration[7.0]
  def up
    execute <<~SQL.squish
      UPDATE omni.campaign_cooldowns SET cooldown_until = updated_at + INTERVAL '30 days'
      WHERE reason_code = '130403' AND cooldown_until > TIMESTAMP '9000-01-01'
    SQL
  end

  def down; end
end
