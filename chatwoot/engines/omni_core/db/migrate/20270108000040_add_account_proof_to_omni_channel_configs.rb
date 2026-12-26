# frozen_string_literal: true

# Whether Meta confirmed that the channel's token opens its Page or account: 'verified',
# 'mismatch', or NULL while nobody asked (channels connected before this check).
class AddAccountProofToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :account_proof, :string
  end
end
