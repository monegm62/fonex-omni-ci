# frozen_string_literal: true

# Messages for store events: the connected stores, one rule per event and the events received.
# The sends are recipients of campaigns marked by omni.campaigns.origin. Adds only.
class CreateOmniStoreEvents < ActiveRecord::Migration[7.0]
  def up
    add_column 'omni.workspace_settings', :store_events_enabled, :boolean, null: false, default: false
    add_column 'omni.campaigns', :origin, :string
    add_index 'omni.campaigns', :updated_at, where: "origin = 'store_event'", name: 'idx_omni_campaigns_store_events_age'
    create_connections
    create_rules
    create_events
  end

  def down
    # The old code would send them as ordinary campaigns.
    cancel_store_campaigns
    drop_table 'omni.store_events', if_exists: true
    drop_table 'omni.store_event_rules', if_exists: true
    drop_table 'omni.store_connections', if_exists: true
    remove_column 'omni.campaigns', :origin, if_exists: true
    remove_column 'omni.workspace_settings', :store_events_enabled, if_exists: true
  end

  private

  def cancel_store_campaigns
    execute(<<~SQL.squish)
      UPDATE omni.campaign_recipients SET status = 'cancelled', updated_at = NOW()
      WHERE status = 'pending' AND campaign_id IN (SELECT id FROM omni.campaigns WHERE origin = 'store_event')
    SQL
    execute(<<~SQL.squish)
      UPDATE omni.campaigns SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
      WHERE origin = 'store_event' AND status IN ('running', 'scheduled', 'paused')
    SQL
  end

  def create_connections
    create_table 'omni.store_connections' do |t|
      t.bigint :account_id, null: false
      t.string :name, null: false
      t.string :platform, null: false
      t.string :token, null: false
      t.text :encrypted_secret, null: false
      t.jsonb :status_map, null: false, default: {}
      t.boolean :enabled, null: false, default: true
      # Deleted by the Admin; a job removes it.
      t.datetime :removed_at
      t.timestamps
    end
    add_index 'omni.store_connections', :token, unique: true, name: 'idx_omni_store_connections_token'
    add_index 'omni.store_connections', :account_id, name: 'idx_omni_store_connections_account'
    add_foreign_key 'omni.store_connections', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def create_rules
    create_table 'omni.store_event_rules' do |t|
      t.bigint :account_id, null: false
      t.string :event_type, null: false
      t.boolean :enabled, null: false, default: false
      t.bigint :channel_config_id
      t.string :template_name
      t.string :template_language
      t.jsonb :variables, null: false, default: []
      t.string :button_value
      t.string :header_media_url
      t.integer :wait_minutes, null: false, default: 0
      t.integer :max_age_minutes, null: false, default: 1440
      t.timestamps
    end
    add_index 'omni.store_event_rules', %i[account_id event_type], unique: true, name: 'idx_omni_store_event_rules_type'
    add_foreign_key 'omni.store_event_rules', 'public.accounts', column: :account_id, on_delete: :cascade
  end

  def create_events
    create_table 'omni.store_events' do |t|
      event_columns(t)
      t.timestamps
    end
    event_indexes
    add_foreign_key 'omni.store_events', 'public.accounts', column: :account_id, on_delete: :cascade
    add_foreign_key 'omni.store_events', 'omni.store_connections', column: :store_connection_id, on_delete: :cascade
  end

  # Every lookup has one: the table takes millions of rows a day.
  def event_indexes
    add = ->(columns, name, **options) { add_index 'omni.store_events', columns, name: "idx_omni_store_events_#{name}", **options }
    # The same delivery is stored once, and one message goes per order and event.
    add.call(%i[store_connection_id dedupe_key], 'dedupe', unique: true)
    add.call(%i[store_connection_id send_key], 'send', unique: true, where: 'send_key IS NOT NULL')
    add.call(%i[store_connection_id order_ref], 'order', where: 'order_ref IS NOT NULL')
    add.call(%i[store_connection_id cart_ref], 'cart', where: 'cart_ref IS NOT NULL')
    add.call(%i[account_id id], 'recent')
    add.call(%i[account_id phone_hmac], 'phone', where: 'phone_hmac IS NOT NULL')
    add.call(%i[account_id email_hmac], 'email', where: 'email_hmac IS NOT NULL')
    add.call(%i[status updated_at], 'status')
    add.call(%i[recipient_id], 'recipient', where: 'recipient_id IS NOT NULL')
    add.call(%i[created_at], 'age')
  end

  def event_columns(table)
    table.bigint :account_id, null: false
    table.bigint :store_connection_id, null: false
    table.string :dedupe_key, null: false
    table.string :event_type, null: false
    table.string :order_ref
    table.string :order_number
    table.string :cart_ref
    table.string :phone_hmac
    table.string :email_hmac
    table.text :encrypted_payload
    table.string :status, null: false, default: 'received'
    table.string :reason
    table.datetime :occurred_at, null: false
    table.datetime :due_at
    table.string :send_key
    table.bigint :recipient_id
    table.integer :failures, null: false, default: 0
  end
end
