# frozen_string_literal: true

# One row for a post that people commented on: what it says (shown beside its comments) and whether it is muted.
class CreateOmniSocialPosts < ActiveRecord::Migration[7.1]
  disable_ddl_transaction!

  POST_INDEX = 'idx_omni_social_comments_channel_post'

  def up
    create_posts unless table_exists?('omni.social_posts')
    without_time_limit do
      # A cancelled run leaves an index with this name that is used for nothing.
      remove_index 'omni.social_comments', name: POST_INDEX, algorithm: :concurrently if left_invalid?
      add_index 'omni.social_comments', %i[channel_config_id post_id], name: POST_INDEX, algorithm: :concurrently, if_not_exists: true
    end
  end

  def down
    remove_index 'omni.social_comments', name: POST_INDEX, algorithm: :concurrently, if_exists: true
    drop_table 'omni.social_posts', if_exists: true
  end

  private

  def create_posts
    transaction do
      create_table 'omni.social_posts' do |t|
        t.bigint :account_id, null: false
        t.bigint :channel_config_id, null: false
        t.string :post_id, null: false
        t.text :permalink
        t.text :body
        t.text :image_url
        t.string :ad_id
        t.string :ad_title
        t.string :original_media_id
        t.datetime :content_asked_at
        t.datetime :content_at
        t.datetime :muted_at
        t.datetime :muted_until
        t.bigint :muted_by_id
        t.bigint :skipped_comments, null: false, default: 0
        t.timestamps
      end
      add_index 'omni.social_posts', %i[channel_config_id post_id], unique: true, name: 'idx_omni_social_posts_channel_post'
      add_index 'omni.social_posts', %i[channel_config_id muted_at], where: 'muted_at IS NOT NULL', name: 'idx_omni_social_posts_muted'
      add_index 'omni.social_posts', :account_id, name: 'idx_omni_social_posts_account'
      add_foreign_key 'omni.social_posts', 'public.accounts', column: :account_id, on_delete: :cascade
      add_foreign_key 'omni.social_posts', 'omni.channel_configs', column: :channel_config_id, on_delete: :cascade
    end
  end

  # A request may take 14 seconds (config/database.yml); an index on a large table takes longer.
  def without_time_limit
    limit = select_value('SHOW statement_timeout')
    execute('SET statement_timeout = 0')
    yield
  ensure
    execute("SET statement_timeout = #{connection.quote(limit)}") if limit
  end

  def left_invalid?
    select_value("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('omni.#{POST_INDEX}') AND NOT indisvalid").present?
  end
end
