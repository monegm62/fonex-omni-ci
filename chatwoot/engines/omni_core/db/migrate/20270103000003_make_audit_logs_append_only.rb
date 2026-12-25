# frozen_string_literal: true

class MakeAuditLogsAppendOnly < ActiveRecord::Migration[7.0]
  def up
    unless index_exists?('omni.audit_logs', %i[account_id created_at], name: 'idx_omni_audit_logs_account_created')
      add_index 'omni.audit_logs', %i[account_id created_at], name: 'idx_omni_audit_logs_account_created'
    end
    unless index_exists?('omni.audit_logs', :action, name: 'idx_omni_audit_logs_action')
      add_index 'omni.audit_logs', :action, name: 'idx_omni_audit_logs_action'
    end

    execute <<~SQL.squish
      CREATE OR REPLACE FUNCTION omni.prevent_audit_log_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'omni.audit_logs is append-only; UPDATE and DELETE are prohibited';
      END;
      $$ LANGUAGE plpgsql;
    SQL

    execute <<~SQL.squish
      DROP TRIGGER IF EXISTS trg_omni_audit_logs_append_only ON omni.audit_logs;
      CREATE TRIGGER trg_omni_audit_logs_append_only
      BEFORE UPDATE OR DELETE ON omni.audit_logs
      FOR EACH ROW
      EXECUTE FUNCTION omni.prevent_audit_log_mutation();
    SQL
  end

  def down
    execute 'DROP TRIGGER IF EXISTS trg_omni_audit_logs_append_only ON omni.audit_logs;'
    execute 'DROP FUNCTION IF EXISTS omni.prevent_audit_log_mutation();'

    if index_exists?('omni.audit_logs', :action, name: 'idx_omni_audit_logs_action')
      remove_index 'omni.audit_logs', name: 'idx_omni_audit_logs_action'
    end
    if index_exists?('omni.audit_logs', %i[account_id created_at], name: 'idx_omni_audit_logs_account_created')
      remove_index 'omni.audit_logs', name: 'idx_omni_audit_logs_account_created'
    end
  end
end
