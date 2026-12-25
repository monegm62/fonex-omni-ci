# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# CI run 50332049286 (honest Phase 6 load seed): where the report time went.
# These pin the query shapes that removed it; the timings are in the load spec.
RSpec.describe 'Omni report query cost' do
  let(:workspace) { Account.create!(name: 'Query Cost Reports') }
  let(:user) { User.create!(name: 'Cost Admin', email: 'cost.admin@example.test', password: 'Password1!') }
  let(:scope) { Omni::Reports::ScopeContext.new(account: workspace, user: user, role: 'admin') }

  before { Omni::WorkspaceMembership.create!(account: workspace, user: user, role: 'admin') }

  def captured_sql(&)
    queries = []
    callback = ->(event) { queries << event.payload[:sql].to_s }
    ActiveSupport::Notifications.subscribed(callback, 'sql.active_record', &)
    queries
  end

  # Live Q6 took 307 ms: the event KPI counts read every event of the day
  # (4,583 assigned/resolved rows, a parallel seq scan, one latest-queue-entry
  # lookup each) to count four event types. Filtering by those types lets the
  # (account_id, event_type, occurred_at) index find only them.
  it 'counts event KPIs from the four event types only' do
    sql = captured_sql { Omni::Reports::LivePerformanceService.new(scope: scope).call({ tab: 'overall' }) }
    kpi_sql = sql.find { |q| q.include?("FILTER (WHERE e.event_type = 'manual_joined')") }
    expect(kpi_sql).to include('e.event_type IN (')
    %w[handover_timeout transferred_agent transferred_workgroup manual_joined].each do |type|
      expect(kpi_sql).to include("'#{type}'")
    end
  end

  # FTS (270 ms) and Live Q6: the parallel workers finished in ~16-30 ms but
  # Gather waited until ~245-277 ms for them on the CI runner. Report queries
  # touch at most a window of rows; worker startup costs more than it saves.
  it 'runs report queries without parallel workers, JIT, and with 32 MB work_mem' do
    row = scope.exec_query(<<~SQL).first
      SELECT current_setting('max_parallel_workers_per_gather') AS workers,
             current_setting('jit') AS jit, current_setting('work_mem') AS work_mem
    SQL
    expect(row).to eq('workers' => '0', 'jit' => 'off', 'work_mem' => '32MB')
  end

  # Every report scans the dirty list; it must not be left full of dead
  # versions between autovacuum runs (load spec: 63-81 ms per query).
  it 'vacuums the dirty list after every ~1000 changes' do
    options = ActiveRecord::Base.connection.select_value(<<~SQL)
      SELECT array_to_string(reloptions, ',') FROM pg_class
      WHERE oid = 'omni.report_metrics_dirty'::regclass
    SQL
    expect(options.split(',')).to include('autovacuum_vacuum_scale_factor=0', 'autovacuum_vacuum_threshold=1000',
                                          'autovacuum_analyze_scale_factor=0', 'autovacuum_analyze_threshold=500')
  end
end
