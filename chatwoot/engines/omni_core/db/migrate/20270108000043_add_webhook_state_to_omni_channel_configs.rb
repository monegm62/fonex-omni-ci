# frozen_string_literal: true

# How the last subscription to Meta's webhooks went for a Messenger, Instagram or comment channel:
# 'subscribed', or why not; NULL while it was never kept. (WhatsApp keeps its own on the number.)
class AddWebhookStateToOmniChannelConfigs < ActiveRecord::Migration[7.0]
  def change
    add_column 'omni.channel_configs', :webhook_state, :string
  end
end
