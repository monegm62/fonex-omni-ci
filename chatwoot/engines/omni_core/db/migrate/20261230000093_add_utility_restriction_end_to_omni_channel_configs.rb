# frozen_string_literal: true

class AddUtilityRestrictionEndToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    # Meta's own expiry of a utility restriction, when it gives one.
    add_column 'omni.channel_configs', :utility_restricted_until, :datetime
  end
end
