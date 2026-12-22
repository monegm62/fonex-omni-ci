# frozen_string_literal: true

class CreateOmniAuditLogs < ActiveRecord::Migration[7.0]
  def up
    create_table 'omni.audit_logs' do |t|
      t.bigint :account_id
      t.bigint :actor_user_id
      t.string :action, null: false
      t.string :target_type
      t.string :target_id
      t.jsonb :metadata, null: false, default: {}
      t.string :ip_address
      t.string :user_agent
      t.datetime :created_at, null: false
    end

    add_index 'omni.audit_logs', [:account_id, :created_at], name: 'idx_omni_audit_logs_account_created'
    add_index 'omni.audit_logs', :actor_user_id, name: 'idx_omni_audit_logs_actor'
    add_index 'omni.audit_logs', :action, name: 'idx_omni_audit_logs_action'
  end

  def down
    drop_table 'omni.audit_logs', if_exists: true
  end
end
