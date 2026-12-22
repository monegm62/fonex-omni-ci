# frozen_string_literal: true

class CreateOmniSocialComments < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.social_comments' do |t|
      t.bigint :account_id, null: false
      t.bigint :channel_config_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :message_id
      t.string :platform, null: false
      t.string :post_id, null: false
      t.string :external_comment_id, null: false
      t.string :parent_comment_id
      t.string :commenter_id
      t.string :commenter_name
      t.text :body
      t.string :permalink_url
      t.boolean :is_hidden, null: false, default: false
      t.boolean :is_deleted, null: false, default: false
      t.datetime :dm_replied_at
      t.jsonb :metadata, null: false, default: {}
      t.timestamps
    end

    add_index 'omni.social_comments', %i[channel_config_id external_comment_id],
              unique: true,
              name: 'idx_omni_social_comments_channel_ext_id'
    add_index 'omni.social_comments', :conversation_id, name: 'idx_omni_social_comments_conversation_id'
    add_index 'omni.social_comments', %i[account_id platform], name: 'idx_omni_social_comments_account_platform'

    add_foreign_key 'omni.social_comments', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.social_comments', 'omni.channel_configs', column: :channel_config_id, on_delete: :cascade
    add_foreign_key 'omni.social_comments', 'public.conversations', column: :conversation_id, on_delete: :cascade
  end

  def down
    drop_table 'omni.social_comments', if_exists: true
  end
end
