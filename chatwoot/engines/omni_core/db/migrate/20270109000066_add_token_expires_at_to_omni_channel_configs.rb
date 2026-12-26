# frozen_string_literal: true

# When the Instagram Login token of a comments channel ends. Unknown until it has been renewed once.
class AddTokenExpiresAtToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :token_expires_at, :datetime
  end
end
