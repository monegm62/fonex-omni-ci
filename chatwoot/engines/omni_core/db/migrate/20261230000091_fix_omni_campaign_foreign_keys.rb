# frozen_string_literal: true

# Campaigns must not block deleting a channel or an inbox: they go with it, like the channel's config and
# audience uploads do. Also indexes the conversation foreign key, used when a conversation is deleted.
class FixOmniCampaignForeignKeys < ActiveRecord::Migration[7.0]
  def up
    change_on_delete(:cascade)
    add_index 'omni.campaign_recipients', :conversation_id,
              where: 'conversation_id IS NOT NULL', name: 'idx_omni_camp_rec_conversation'
  end

  def down
    remove_index 'omni.campaign_recipients', name: 'idx_omni_camp_rec_conversation'
    change_on_delete(:restrict)
  end

  private

  def change_on_delete(action)
    { channel_config_id: 'omni.channel_configs', inbox_id: 'public.inboxes' }.each do |column, table|
      remove_foreign_key 'omni.campaigns', column: column
      add_foreign_key 'omni.campaigns', table, column: column, on_delete: action
    end
  end
end
