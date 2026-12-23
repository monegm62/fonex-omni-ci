# frozen_string_literal: true

# Phase 6 round 6: the load spec found real slow report queries on the CI
# runner (live 268ms, historical 3.3s, adherence 783ms against a 200ms
# limit). These covering indexes support the set-based metric resolution
# in Omni::Reports::ConversationMetrics and the two-part state-log load
# in AdherenceService, so the hot paths are index-only scans.
class AddReportsPerformanceIndexes < ActiveRecord::Migration[7.0]
  disable_ddl_transaction!

  INDEXES = {
    'idx_omni_reporting_events_conv_name' =>
      'ON public.reporting_events (account_id, conversation_id, name, created_at, id) INCLUDE (value)',
    'idx_omni_queue_entries_conv_latest_cov' =>
      'ON omni.queue_entries (account_id, conversation_id, enqueued_at DESC, id DESC) ' \
      'INCLUDE (workgroup_id, status, assigned_user_id, assigned_at, abandoned_at, completed_at, ' \
      'handover_count, priority)',
    'idx_omni_queue_entries_acct_enqueued_cov' =>
      'ON omni.queue_entries (account_id, enqueued_at) ' \
      'INCLUDE (workgroup_id, conversation_id, assigned_at, abandoned_at, completed_at)',
    'idx_omni_conv_events_conv_type_time' =>
      'ON omni.conversation_events (account_id, conversation_id, event_type, occurred_at DESC, id DESC)',
    'idx_omni_conversations_acct_created_cov' =>
      'ON public.conversations (account_id, created_at DESC, id DESC) ' \
      'INCLUDE (status, assignee_id, inbox_id, contact_id, team_id, display_id, status_changed_at)',
    'idx_omni_agent_state_logs_user_started_cov' =>
      'ON omni.agent_state_logs (account_id, user_id, started_at, id) INCLUDE (state, ended_at)',
    'idx_omni_agent_state_logs_user_ended' =>
      'ON omni.agent_state_logs (account_id, user_id, ended_at, started_at) INCLUDE (state)'
  }.freeze

  def up
    INDEXES.each do |name, definition|
      execute "CREATE INDEX CONCURRENTLY IF NOT EXISTS #{name} #{definition};"
    end
    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_agent_state_logs_user_open
      ON omni.agent_state_logs (account_id, user_id, started_at) INCLUDE (state)
      WHERE ended_at IS NULL;
    SQL
    # Superseded by the covering indexes above.
    execute 'DROP INDEX CONCURRENTLY IF EXISTS omni.idx_omni_queue_entries_acct_conv_latest;'
    execute 'DROP INDEX CONCURRENTLY IF EXISTS public.idx_omni_conversations_acct_created_at;'
  end

  def down
    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_conversations_acct_created_at
      ON public.conversations (account_id, created_at);
    SQL
    execute <<~SQL.squish
      CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_omni_queue_entries_acct_conv_latest
      ON omni.queue_entries (account_id, conversation_id, enqueued_at DESC, id DESC);
    SQL
    execute 'DROP INDEX CONCURRENTLY IF EXISTS omni.idx_omni_agent_state_logs_user_open;'
    INDEXES.each_key do |name|
      schema = name.include?('reporting_events') || name.include?('conversations') ? 'public' : 'omni'
      execute "DROP INDEX CONCURRENTLY IF EXISTS #{schema}.#{name};"
    end
  end
end
