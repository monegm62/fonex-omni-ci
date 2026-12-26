# frozen_string_literal: true

# Since when Meta blocks the Page of a Messenger or comment channel, and until when if it said so.
class AddMetaBlockToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :meta_blocked_at, :datetime
    add_column 'omni.channel_configs', :meta_blocked_until, :datetime
  end
end
