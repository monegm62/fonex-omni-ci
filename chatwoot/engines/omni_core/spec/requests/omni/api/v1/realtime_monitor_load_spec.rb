# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Phase 4 Load & Index Benchmark — 50 Agents, 2,000 Open + 200,000 Old Resolved (🟠 4)',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Scale Monitor Demo') }

  it 'aggregates 50 agents / 2,000 open + 200,000 old resolved via index range scan < 50 ms with exact SQL parity' do
    channel_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Scale Webchat', tag: 'scale_web' }
    )
    inbox_id = channel_cfg.inbox_id

    # Create 50 workspace agents across 5 workgroups
    now = Time.current
    password_hash = User.new(password: "Scale!#{SecureRandom.hex(10)}").encrypted_password
    user_rows = (1..50).map do |i|
      {
        email: "scale.agent#{i}@demo.local", name: "Scale Agent #{i}", display_name: "Scale Agent #{i}",
        provider: 'email', uid: "scale.agent#{i}@demo.local", encrypted_password: password_hash,
        confirmed_at: now, pubsub_token: SecureRandom.base58(24), created_at: now, updated_at: now
      }
    end
    User.insert_all!(user_rows)
    agents = User.where(email: user_rows.map { |r| r[:email] }).order(:id).to_a
    ws_rows = agents.map do |u|
      { account_id: workspace.id, user_id: u.id, role: 'agent', created_at: now, updated_at: now }
    end
    Omni::WorkspaceMembership.insert_all!(ws_rows)
    AccountUser.insert_all!(agents.map { |u| { account_id: workspace.id, user_id: u.id, role: 0, created_at: now, updated_at: now } })
    Omni::AgentState.insert_all!(
      agents.each_with_index.map do |u, idx|
        { account_id: workspace.id, user_id: u.id, state: idx < 35 ? 'ready' : 'offline',
          since: now - 10.minutes, last_heartbeat_at: now, created_at: now, updated_at: now }
      end
    )

    workgroups = (1..5).map do |g|
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: "Scale Group #{g}", priority: g, member_ids: agents[((g - 1) * 10), 10].map(&:id) }
      )
    end
    team_ids = workgroups.map(&:chatwoot_team_id)

    contact = Contact.create!(account: workspace, name: 'Scale Contact', email: 'scale.contact@example.test')
    ci = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: 'scale-ci-1')

    # Bulk-insert 200,000 old resolved conversations (30 days ago) + 50 resolved today + 2,000 live conversations
    # using pure PostgreSQL generate_series for fast CI execution (~2-3s).
    conn = ActiveRecord::Base.connection
    old_ts = (now - 30.days).utc.strftime('%Y-%m-%d %H:%M:%S')
    today_ts = now.utc.strftime('%Y-%m-%d %H:%M:%S')
    acct_id = workspace.id

    conn.execute(<<~SQL.squish)
      INSERT INTO conversations (
        account_id, inbox_id, status, contact_id, contact_inbox_id, display_id,
        uuid, created_at, updated_at, last_activity_at, status_changed_at
      )
      SELECT
        #{acct_id}, #{inbox_id}, 1, #{contact.id}, #{ci.id}, gs,
        gen_random_uuid(), '#{old_ts}', '#{old_ts}', '#{old_ts}', '#{old_ts}'
      FROM generate_series(1, 200000) AS gs
    SQL

    conn.execute(<<~SQL.squish)
      INSERT INTO conversations (
        account_id, inbox_id, status, contact_id, contact_inbox_id, display_id, team_id,
        uuid, created_at, updated_at, last_activity_at, status_changed_at
      )
      SELECT
        #{acct_id}, #{inbox_id}, 1, #{contact.id}, #{ci.id}, 200000 + gs,
        (ARRAY[#{team_ids.join(',')}])[1 + ((gs - 1) % 5)],
        gen_random_uuid(), '#{today_ts}', '#{today_ts}', '#{today_ts}', '#{today_ts}'
      FROM generate_series(1, 50) AS gs
    SQL

    agent_ids_sql = agents.map(&:id).join(',')
    # 2,000 live conversations: 500 queued (open, nil), 1200 active (open, assigned), 200 bot (pending), 100 snoozed
    conn.execute(<<~SQL.squish)
      INSERT INTO conversations (
        account_id, inbox_id, status, assignee_id, team_id, contact_id, contact_inbox_id,
        display_id, uuid, created_at, updated_at, last_activity_at, status_changed_at, waiting_since
      )
      SELECT
        #{acct_id}, #{inbox_id},
        CASE
          WHEN gs <= 1700 THEN 0
          WHEN gs <= 1900 THEN 2
          ELSE 3
        END,
        CASE
          WHEN gs > 500 AND gs <= 1700 THEN (ARRAY[#{agent_ids_sql}])[1 + ((gs - 1) % 50)]
          ELSE NULL
        END,
        (ARRAY[#{team_ids.join(',')}])[1 + ((gs - 1) % 5)],
        #{contact.id}, #{ci.id}, 201000 + gs, gen_random_uuid(),
        '#{today_ts}', '#{today_ts}', '#{today_ts}', '#{today_ts}',
        CASE WHEN gs <= 500 THEN '#{today_ts}'::timestamp ELSE NULL END
      FROM generate_series(1, 2000) AS gs
    SQL

    conn.execute('ANALYZE conversations')

    # Phase 4 review 🟡 2: Insert ~200,000 historical assignment events (on old resolved rows) +
    # 1,200 live assignment events so EXPLAIN verifies join_latest_assign_events skips full history.
    conn.execute(<<~SQL.squish)
      INSERT INTO omni.conversation_events (
        account_id, conversation_id, event_type, summary, metadata, occurred_at, created_at
      )
      SELECT
        c.account_id, c.id, 'assigned', 'Historical assignment', '{}'::jsonb, c.created_at, c.created_at
      FROM conversations c
      WHERE c.account_id = #{acct_id} AND c.status = 1 AND c.status_changed_at < '#{today_ts}'
    SQL

    conn.execute(<<~SQL.squish)
      INSERT INTO omni.conversation_events (
        account_id, conversation_id, event_type, summary, metadata, occurred_at, created_at
      )
      SELECT
        c.account_id, c.id, 'manual_joined', 'Live assignment', '{}'::jsonb, c.created_at, c.created_at
      FROM conversations c
      WHERE c.account_id = #{acct_id} AND c.status = 0 AND c.assignee_id IS NOT NULL
    SQL

    conn.execute('ANALYZE omni.conversation_events')

    agg = Omni::MonitorAggregator.new(account: workspace, now: now)

    # 🟠 4: EXPLAIN (ANALYZE, BUFFERS) on resolved_today_relation across 200,050 resolved rows
    resolved_sql = agg.resolved_today_relation.to_sql
    resolved_plan = conn.select_values("EXPLAIN (ANALYZE, BUFFERS) #{resolved_sql}").join("\n")
    live_sql = agg.live_conversations_relation.to_sql
    live_plan = conn.select_values("EXPLAIN (ANALYZE, BUFFERS) #{live_sql}").join("\n")

    # 🟡 2: EXPLAIN (ANALYZE, BUFFERS) on join_latest_assign_events across 201,200 events
    p_mod = Omni::MonitorStatusPredicates
    ev_base = p_mod.with_attribution_joins(agg.live_conversations_relation)
    ev_rel, handle_expr = p_mod.join_latest_assign_events(ev_base, workspace.id)
    wg_node = p_mod.effective_workgroup_id_node
    ev_sql = ev_rel.group(wg_node).select(wg_node, p_mod.min_when(p_mod.conv_table[:assignee_id].not_eq(nil), handle_expr)).to_sql
    events_plan = conn.select_values("EXPLAIN (ANALYZE, BUFFERS) #{ev_sql}").join("\n")

    puts "\n[OMNI_PHASE4_RESOLVED_EXPLAIN_START]\n#{resolved_plan}\n[OMNI_PHASE4_RESOLVED_EXPLAIN_END]\n"
    puts "\n[OMNI_PHASE4_LIVE_EXPLAIN_START]\n#{live_plan}\n[OMNI_PHASE4_LIVE_EXPLAIN_END]\n"
    puts "\n[OMNI_PHASE4_EVENTS_EXPLAIN_START]\n#{events_plan}\n[OMNI_PHASE4_EVENTS_EXPLAIN_END]\n"

    expect(resolved_plan).to include('idx_omni_conv_acct_status_changed_at')
    exec_ms = resolved_plan[/Execution Time:\s+([\d.]+)\s+ms/, 1].to_f
    expect(exec_ms).to be < 50.0
    expect(events_plan).to include('idx_omni_conv_events_conv_time')
    expect(events_plan).not_to include('Seq Scan on conversation_events')
    events_exec_ms = events_plan[/Execution Time:\s+([\d.]+)\s+ms/, 1].to_f
    expect(events_exec_ms).to be < 100.0

    # Cold full snapshot aggregation (50 agents, 5 workgroups, 2,000 live + 200,050 resolved + 201,200 events)
    t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    snap = agg.build_unscoped_snapshot
    cold_ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000.0).round(2)

    expect(snap[:overview]).to eq(
      with_operator: 200, queued: 500, pending: 0, active: 1200, snoozed: 100, resolved: 50, all: 2050
    )
    expect(snap[:workgroups].size).to eq(5)
    expect(snap[:members].size).to eq(50)
    expect(cold_ms).to be < 2000.0

    # Warm Redis cache hit
    ver = Omni::MonitorSnapshotPublisher.current_version(workspace.id)
    Omni::MonitorSnapshotPublisher.write_snapshot_if_current!(account_id: workspace.id, expected_version: ver, snapshot: snap)
    t1 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    cached_res = agg.overview
    warm_ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t1) * 1000.0).round(2)
    expect(cached_res.dig(:meta, :cached)).to be(true)
    expect(cached_res.dig(:overview, :all)).to eq(2050)

    puts "\n[OMNI_PHASE4_LOAD_BENCHMARK] resolved_explain_ms=#{exec_ms} events_explain_ms=#{events_exec_ms} " \
         "cold_snapshot_ms=#{cold_ms} warm_redis_ms=#{warm_ms}\n"
  end
end
