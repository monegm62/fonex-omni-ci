# frozen_string_literal: true

# Limits the installation owner may set per company. NULL means no limit. seats_limit and
# channel_limits stay as they are: their defaults were never meant to block anybody.
class AddCompanyLimitsToOmniLicenses < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.licenses', :max_users, :integer
    add_column 'omni.licenses', :max_channels, :integer
    add_column 'omni.licenses', :max_ai_cost_cents, :integer
  end
end
