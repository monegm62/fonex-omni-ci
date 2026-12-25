# frozen_string_literal: true

# The help centre: the public page of a workspace (Off), its categories, articles, their earlier
# versions, readers' votes and searches that found nothing. Everything goes with the workspace.
class CreateOmniHelpCenter < ActiveRecord::Migration[7.0]
  TABLES = %w[help_search_misses help_votes help_article_versions help_articles help_categories help_centers].freeze

  def up
    create_centers
    create_categories
    create_articles
    create_history
    create_readers
    TABLES.each { |name| add_foreign_key "omni.#{name}", 'public.accounts', column: :account_id, on_delete: :cascade }
  end

  def down
    TABLES.each { |name| drop_table "omni.#{name}", if_exists: true }
  end

  private

  def create_centers
    create_table 'omni.help_centers' do |t|
      t.bigint :account_id, null: false
      t.boolean :enabled, null: false, default: false
      t.string :slug, limit: 40
      t.string :title, limit: 120
      t.timestamps
    end
    add_index 'omni.help_centers', :account_id, unique: true, name: 'idx_omni_help_centers_account'
    add_index 'omni.help_centers', :slug, unique: true, name: 'idx_omni_help_centers_slug'
  end

  def create_categories
    create_table 'omni.help_categories' do |t|
      t.bigint :account_id, null: false
      t.string :name, limit: 120, null: false
      t.string :name_ar, limit: 120, null: false, default: ''
      t.integer :position, null: false, default: 0
      t.timestamps
    end
    add_index 'omni.help_categories', :account_id, name: 'idx_omni_help_categories_account'
  end

  def create_articles
    create_table 'omni.help_articles' do |t|
      t.bigint :account_id, null: false
      t.bigint :category_id
      # The English and Arabic versions of one article share it.
      t.uuid :translation_group, null: false
      t.string :language, limit: 2, null: false
      t.string :audience, limit: 10, null: false, default: 'internal'
      t.string :status, limit: 10, null: false, default: 'draft'
      t.string :title, limit: 200, null: false
      t.text :body_html, null: false, default: ''
      t.text :body_text, null: false, default: ''
      t.text :search_text, null: false, default: ''
      t.integer :views, null: false, default: 0
      t.bigint :created_by_user_id
      t.bigint :updated_by_user_id
      t.timestamps
    end
    add_index 'omni.help_articles', %i[account_id translation_group language], unique: true, name: 'idx_omni_help_articles_language'
    add_index 'omni.help_articles', %i[account_id status audience], name: 'idx_omni_help_articles_status'
    execute "CREATE INDEX idx_omni_help_articles_search ON omni.help_articles USING gin (to_tsvector('simple', search_text))"
    add_foreign_key 'omni.help_articles', 'omni.help_categories', column: :category_id, on_delete: :nullify
  end

  def create_history
    create_table 'omni.help_article_versions' do |t|
      t.bigint :account_id, null: false
      t.bigint :article_id, null: false
      t.string :title, limit: 200, null: false
      t.text :body_html, null: false, default: ''
      t.bigint :user_id
      t.datetime :created_at, null: false
    end
    add_index 'omni.help_article_versions', :article_id, name: 'idx_omni_help_versions_article'
    add_foreign_key 'omni.help_article_versions', 'omni.help_articles', column: :article_id, on_delete: :cascade
  end

  def create_readers
    create_table 'omni.help_votes' do |t|
      t.bigint :account_id, null: false
      t.bigint :article_id, null: false
      t.boolean :helpful, null: false
      t.string :comment, limit: 1000, null: false, default: ''
      t.datetime :created_at, null: false
    end
    add_index 'omni.help_votes', %i[account_id article_id], name: 'idx_omni_help_votes_article'
    add_index 'omni.help_votes', %i[account_id id], where: "comment <> ''", name: 'idx_omni_help_votes_comments'
    add_foreign_key 'omni.help_votes', 'omni.help_articles', column: :article_id, on_delete: :cascade

    create_table 'omni.help_search_misses' do |t|
      t.bigint :account_id, null: false
      t.string :source, limit: 10, null: false
      t.string :query, limit: 100, null: false
      t.integer :hits, null: false, default: 1
      t.datetime :last_at, null: false
    end
    add_index 'omni.help_search_misses', %i[account_id source query], unique: true, name: 'idx_omni_help_misses_query'
  end
end
