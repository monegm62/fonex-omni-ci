# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# 50,000 open clocks, and 200,000 settled over 30 days: the sweep stays on its indexes, and a 7 day report
# (the range the other report scale specs measure) stays within their limit.
RSpec.describe 'SLA scale: sweep plan and report time', type: :request do
  let!(:account) { Account.create!(name: 'Acme SLA Load') }

  def sql(statement)
    ActiveRecord::Base.connection.execute(statement)
  end

  def explain(relation)
    sql("EXPLAIN (ANALYZE, FORMAT TEXT) #{relation.to_sql}").map { |r| r['QUERY PLAN'] }.join("\n")
  end

  before do
    sql(<<~SQL.squish)
      INSERT INTO omni.sla_targets (account_id, conversation_id, policy_id, policy_name, kind, state, target_sec,
        remaining_sec, started_at, resumed_at, warn_at, due_at, created_at, updated_at)
      SELECT #{account.id}, g, 1, 'Standard', 'resolution', 'running', 3600, 3600, now(), now(),
        now() + (g || ' seconds')::interval, now() + ((g + 600) || ' seconds')::interval, now(), now()
      FROM generate_series(1, 50000) g
    SQL
    sql(<<~SQL.squish)
      INSERT INTO omni.sla_targets (account_id, conversation_id, policy_id, policy_name, kind, state, workgroup_id, user_id,
        target_sec, remaining_sec, started_at, breached_at, completed_at, settled_at, created_at, updated_at)
      SELECT #{account.id}, 100000 + g, (g % 5) + 1, 'Standard', 'first_response', 'met', (g % 8) + 1, (g % 50) + 1,
        600, 600, now(), CASE WHEN g % 10 = 0 THEN now() - ((g % 30) || ' days')::interval END, now(),
        now() - ((g % 30) || ' days')::interval, now(), now()
      FROM generate_series(1, 200000) g
    SQL
    sql('ANALYZE omni.sla_targets')
  end

  it 'reads only the due part of the partial indexes and reports within 200 ms' do
    late = explain(Omni::Sla::Sweep.late_relation(Time.current))
    warning = explain(Omni::Sla::Sweep.warning_relation(Time.current))
    expect(late).to include('ix_omni_sla_targets_due')
    expect(late).not_to include('Seq Scan')
    expect(warning).to include('ix_omni_sla_targets_warn')
    expect(warning).not_to include('Seq Scan')

    admin = User.create!(name: 'Load Admin', email: 'sla.load@example.test', password: 'Sla-Test-Password1!')
    scope = Omni::Reports::ScopeContext.new(account: account, user: admin, role: 'admin')
    service = Omni::Reports::SlaService.new(scope: scope)
    service.call
    started = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    result = service.call
    ms = (Process.clock_gettime(Process::CLOCK_MONOTONIC) - started) * 1000
    puts "\n[OMNI_SLA_LOAD] report_ms=#{ms.round}"

    expect(result[:kpis][:met] + result[:kpis][:missed]).to be > 40_000
    expect(ms).to be < 200.0
  end
end
