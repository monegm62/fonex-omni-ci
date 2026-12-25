# frozen_string_literal: true

# Auto private replies (rules that answer a comment with a private message) and the ad a
# conversation came from. Both add only; nothing existing changes.
class CreateOmniCommentRulesAndAdReferrals < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :comment_rules_enabled, :boolean, null: false, default: false
    create_rules
    create_runs
    create_referrals
  end

  def down
    drop_table 'omni.ad_referrals', if_exists: true
    drop_table 'omni.comment_rule_runs', if_exists: true
    drop_table 'omni.comment_rules', if_exists: true
    remove_column 'omni.workspace_settings', :comment_rules_enabled, if_exists: true
  end

  private

  def create_rules
    create_table 'omni.comment_rules' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false
      t.boolean :enabled, null: false, default: false
      # A comment that arrived before the rule was (last) turned on is never answered.
      t.datetime :activated_at
      t.jsonb :channel_config_ids, null: false, default: []
      t.string :post_scope, null: false, default: 'all'
      t.jsonb :posts, null: false, default: []
      t.jsonb :keywords, null: false, default: []
      t.text :private_message, null: false
      t.jsonb :buttons, null: false, default: []
      t.jsonb :public_replies, null: false, default: []
      t.string :paused_reason
      t.string :paused_code
      t.datetime :paused_at
      t.timestamps
    end
    add_index 'omni.comment_rules', :account_id, name: 'idx_omni_comment_rules_account'
    add_foreign_key 'omni.comment_rules', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def create_runs
    create_table 'omni.comment_rule_runs' do |t|
      t.bigint :account_id, null: false
      t.bigint :comment_rule_id
      t.bigint :channel_config_id, null: false
      t.bigint :social_comment_id, null: false
      t.string :post_id, null: false
      t.string :commenter_id, null: false, default: ''
      t.string :status, null: false, default: 'queued'
      t.string :reason
      t.string :meta_code
      t.integer :attempts, null: false, default: 0
      t.datetime :attempted_at
      t.datetime :sent_at
      t.timestamps
    end
    # The idempotency key: one run per comment, however often Meta delivers it.
    add_index 'omni.comment_rule_runs', :social_comment_id, unique: true, name: 'idx_omni_comment_rule_runs_comment'
    # Once per person per post.
    add_index 'omni.comment_rule_runs', %i[channel_config_id post_id commenter_id],
              unique: true, name: 'idx_omni_comment_rule_runs_person',
              where: "status IN ('queued', 'sending', 'sent') AND commenter_id <> ''"
    add_index 'omni.comment_rule_runs', %i[channel_config_id attempted_at], name: 'idx_omni_comment_rule_runs_rate'
    add_index 'omni.comment_rule_runs', %i[account_id created_at], name: 'idx_omni_comment_rule_runs_recent'
    add_foreign_key 'omni.comment_rule_runs', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.comment_rule_runs', 'omni.comment_rules', column: :comment_rule_id, on_delete: :nullify
    add_foreign_key 'omni.comment_rule_runs', 'omni.social_comments', column: :social_comment_id, on_delete: :cascade
  end

  def create_referrals
    create_table 'omni.ad_referrals' do |t|
      t.bigint :account_id, null: false
      t.bigint :conversation_id, null: false
      t.bigint :message_id
      t.string :platform, null: false
      t.string :source_type, null: false
      t.string :source_id
      t.string :headline
      t.text :body
      t.text :source_url
      t.text :image_url
      t.text :video_url
      t.string :ref
      t.string :click_id
      t.datetime :received_at, null: false
      t.timestamps
    end
    add_index 'omni.ad_referrals', :conversation_id, unique: true, name: 'idx_omni_ad_referrals_conversation'
    add_index 'omni.ad_referrals', %i[account_id received_at], name: 'idx_omni_ad_referrals_received'
    add_foreign_key 'omni.ad_referrals', 'public.accounts', column: :account_id, on_delete: :cascade
    # Erasing a contact destroys its conversations, and the referral (with its click id) goes too.
    add_foreign_key 'omni.ad_referrals', 'public.conversations', column: :conversation_id, on_delete: :cascade
  end
end
