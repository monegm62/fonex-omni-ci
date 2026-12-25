# frozen_string_literal: true

# The public API and outgoing webhooks: the workspace switch (Off), the keys, the writes already
# done for an Idempotency-Key, the webhooks and what was sent to them.
class CreateOmniPublicApi < ActiveRecord::Migration[7.1]
  def up
    add_column 'omni.workspace_settings', :public_api_enabled, :boolean, null: false, default: false

    create_table 'omni.api_keys' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false, limit: 80
      t.string :key_prefix, null: false, limit: 20
      t.string :key_digest, null: false, limit: 64
      t.string :permissions, array: true, null: false, default: []
      t.string :allowed_ranges, array: true, null: false, default: []
      t.bigint :agent_bot_id
      t.bigint :created_by_user_id
      t.datetime :expires_at
      t.datetime :revoked_at
      t.datetime :last_used_at
      t.string :last_used_ip, limit: 45
      t.timestamps
    end
    add_index 'omni.api_keys', :key_prefix, unique: true, name: 'ux_omni_api_keys_prefix'
    add_index 'omni.api_keys', :account_id, name: 'ix_omni_api_keys_account'
    add_foreign_key 'omni.api_keys', 'public.accounts', column: :account_id, on_delete: :cascade

    create_table 'omni.api_requests' do |t|
      t.bigint :api_key_id, null: false
      t.string :idempotency_key, null: false, limit: 100
      t.string :fingerprint, null: false, limit: 64
      t.integer :status
      t.string :resource_type, limit: 20
      t.bigint :resource_id
      t.datetime :created_at, null: false
    end
    add_index 'omni.api_requests', %i[api_key_id idempotency_key], unique: true, name: 'ux_omni_api_requests_key'
    add_foreign_key 'omni.api_requests', 'omni.api_keys', column: :api_key_id, on_delete: :cascade

    create_webhook_tables
  end

  def down
    %w[webhook_deliveries webhook_endpoints api_requests api_keys].each { |table| drop_table "omni.#{table}", if_exists: true }
    remove_column 'omni.workspace_settings', :public_api_enabled, if_exists: true
  end

  private

  def create_webhook_tables
    create_table 'omni.webhook_endpoints' do |t|
      t.bigint :account_id, null: false
      t.text :url, null: false
      t.string :events, array: true, null: false, default: []
      t.text :secret_encrypted, null: false
      t.bigint :created_by_user_id
      t.datetime :paused_at
      t.string :pause_reason, limit: 20
      t.integer :failures_in_a_row, null: false, default: 0
      t.datetime :failing_since
      t.datetime :retry_at
      t.datetime :removed_at
      t.timestamps
    end
    add_index 'omni.webhook_endpoints', :account_id, name: 'ix_omni_webhook_endpoints_account'
    add_foreign_key 'omni.webhook_endpoints', 'public.accounts', column: :account_id, on_delete: :cascade

    # payload_encrypted lives only until the delivery is settled: the log itself holds no message text.
    # Old rows are found from the lowest id up, so created_at needs no index on this busy table.
    create_table 'omni.webhook_deliveries' do |t|
      t.bigint :account_id, null: false
      t.bigint :webhook_endpoint_id, null: false
      t.uuid :event_id, null: false
      t.string :event, null: false, limit: 40
      t.string :status, null: false, limit: 10, default: 'pending'
      t.integer :attempts, null: false, default: 0
      t.text :payload_encrypted
      t.integer :response_status
      t.string :error, limit: 40
      t.datetime :next_attempt_at
      t.datetime :settled_at
      t.timestamps
    end
    add_index 'omni.webhook_deliveries', %i[webhook_endpoint_id id], name: 'ix_omni_webhook_deliveries_log'
    add_index 'omni.webhook_deliveries', %i[webhook_endpoint_id next_attempt_at], where: "status = 'pending'",
                                                                                 name: 'ix_omni_webhook_deliveries_due'
    add_foreign_key 'omni.webhook_deliveries', 'omni.webhook_endpoints', column: :webhook_endpoint_id, on_delete: :cascade
  end
end
