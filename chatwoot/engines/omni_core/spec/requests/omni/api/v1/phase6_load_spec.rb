# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni Phase 6 Scale & EXPLAIN Benchmark — 200k Convs / 2M Msgs / 500k Logs / 50k CSAT (🟡 5)', type: :request do
  # CI run 50332049286: inside one test transaction nothing the seed and the
  # refresher update or delete can ever be vacuumed, so every report query
  # walked ~1M dead omni.report_metrics_dirty versions (63-81 ms each) that
  # production's autovacuum removes. The seed is committed instead; the dirty
  # list and the stored metrics are vacuumed once, as autovacuum would, and
  # the seed is removed after the example. Only this example runs in the load
  # job (whose database is thrown away); it is skipped everywhere else.
  self.use_transactional_tests = false

  let!(:workspace) { Account.create!(name: 'Acme Phase6 Scale') }
  let!(:web_channel) { Channel::WebWidget.create!(account: workspace, website_url: 'https://scale6.example.test') }
  let!(:inbox) { Inbox.create!(account: workspace, name: 'Scale Webchat', channel: web_channel) }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  # The seed is committed, so without this a local RUN_PHASE6_LOAD_SPEC=1 run
  # leaves ~3M rows behind and the next one fails on the seeded agent emails.
  # TRUNCATE (not DELETE) is safe here: this example never runs mixed with
  # transactional examples (it is guarded by the same ENV filter and the load
  # job runs it alone), so nothing another example committed can be wiped.
  # The list is exactly the tables the seed writes, the seeded accounts/users
  # included; CASCADE clears whatever references them.
  seeded_tables = %w[
    public.messages public.csat_survey_responses public.reporting_events public.conversations
    public.contact_inboxes public.contacts public.inboxes public.channel_web_widgets
    public.team_members public.teams public.access_tokens public.users public.accounts
    omni.queue_entries omni.conversation_events omni.agent_state_logs omni.shift_schedules omni.shifts
    omni.workgroup_members omni.workgroups omni.workspace_memberships omni.audit_logs
    omni.conversation_report_metrics omni.report_metrics_dirty omni.sales_orders
  ].join(', ')

  after do
    next unless ENV['RUN_PHASE6_LOAD_SPEC'] == '1'

    ActiveRecord::Base.connection.execute('RESET session_replication_role')
    ActiveRecord::Base.connection.execute("TRUNCATE #{seeded_tables} CASCADE")
  end

  # Every report query runs with ScopeContext::REPORT_QUERY_SETTINGS (no JIT,
  # no parallel workers, 32 MB work_mem); the plans printed here, and the FTS
  # figure measured from one, use the same settings.
  def run_explain(label, sql)
    conn = ActiveRecord::Base.connection
    lines = conn.transaction do
      Omni::Reports::ScopeContext::REPORT_QUERY_SETTINGS.each { |setting| conn.execute(setting) }
      conn.select_values("EXPLAIN (ANALYZE, BUFFERS) #{sql}")
    end
    plan = lines.join("\n")
    exec_ms = plan[/Execution Time:\s+([\d.]+)\s+ms/, 1].to_f
    puts "\n[OMNI_PHASE6_EXPLAIN_#{label}_START]\n#{plan}\n[OMNI_PHASE6_EXPLAIN_#{label}_END]"
    [plan, exec_ms]
  end

  def measure_ms
    t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
    result = yield
    [(Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000.0, result]
  end

  # One untimed warm-up call, then the median of three timed calls
  # (round 6 measurement hygiene; the limits themselves are unchanged).
  def measure_median_ms(&)
    yield
    samples = Array.new(3) { measure_ms(&).first }
    samples.sort[1]
  end

  # Runs the block while capturing its SQL, then prints
  # EXPLAIN (ANALYZE, BUFFERS) for every distinct SELECT it issued, so
  # the CI log shows where each service's time actually goes.
  def explain_service(label, &)
    queries = []
    callback = lambda do |event|
      payload = event.payload
      sql = payload[:sql].to_s.strip
      next if %w[SCHEMA TRANSACTION].include?(payload[:name].to_s)
      next unless sql.match?(/\A(SELECT|WITH)\b/i)

      binds = Array(payload[:binds]).map { |bind| bind.respond_to?(:value) ? bind.value : bind }
      queries << ActiveRecord::Base.sanitize_sql_array([sql.gsub(/\$\d+/, '?'), *binds])
    end
    result = ActiveSupport::Notifications.subscribed(callback, 'sql.active_record', &)
    queries.uniq.each_with_index do |sql, idx|
      run_explain("#{label}_Q#{idx + 1}", sql)
    end
    result
  end

  # Review of phases 4-6, Must fix 5: an honest seed. Three inboxes with
  # working hours ON (Chatwoot's default Mon-Fri 09:00-17:00) in three
  # timezones, so the operational split runs its timezone math; 100 agents
  # in three workgroups; conversation start times spread over the day; and
  # the assigned/resolved conversation_events and conversation_resolved
  # reporting events the metrics read. The 200 ms limits are unchanged.
  let(:agent_count) { 100 }
  let(:inbox_timezones) { %w[Africa/Cairo Asia/Riyadh UTC] }

  def seed_inboxes
    inbox_timezones.each_with_index.map do |tz, idx|
      box = if idx.zero?
              inbox
            else
              Inbox.create!(account: workspace, name: "Scale Webchat #{idx + 1}",
                            channel: Channel::WebWidget.create!(account: workspace,
                                                                website_url: "https://scale6-#{idx}.example.test"))
            end
      box.update!(working_hours_enabled: true, timezone: tz)
      box
    end
  end

  def seed_agents
    Array.new(agent_count) do |idx|
      user = User.create!(name: "Scale Agent #{idx}", email: "scale6.ag#{idx}@demo.local", password: 'Password123!')
      Omni::WorkspaceMembership.create!(account: workspace, user: user, role: idx.zero? ? 'admin' : 'agent')
      user
    end
  end

  # SQL picking element (g mod n) of an id list, for generate_series seeds.
  def pick_sql(ids, series = 'g')
    "(ARRAY[#{ids.map(&:to_i).join(',')}]::bigint[])[1 + ((#{series}) % #{ids.size})::integer]"
  end

  # Conversation start: day g mod 30 back, at a minute of the day that walks
  # through all 24 hours (in and out of working hours).
  def start_sql
    "NOW() - ((g % 30) || ' days')::interval - (((g * 7) % 1440) || ' minutes')::interval"
  end

  it 'runs real service SQL < 200ms (FTS < 300ms with Bitmap Index Scan on idx_omni_messages_fts_ar_en)',
     if: ENV['RUN_PHASE6_LOAD_SPEC'] == '1' do
    conn = ActiveRecord::Base.connection
    acct_id = workspace.id
    inbox_id = inbox.id
    contact = Contact.create!(account: workspace, name: 'Scale Contact')
    inboxes = seed_inboxes
    contact_inboxes = inboxes.each_with_index.map do |box, idx|
      ContactInbox.create!(contact: contact, inbox: box, source_id: "scale-ci-#{idx + 1}")
    end
    agents = seed_agents
    agent = agents.first
    workgroups = agents.each_slice((agent_count / 3.0).ceil).with_index.map do |members, idx|
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: "Scale WG #{idx + 1}", priority: idx + 1, member_ids: members.map(&:id) }, actor: agent
      )
    end
    inbox_ids = inboxes.map(&:id)
    ci_ids = contact_inboxes.map(&:id)
    agent_ids = agents.map(&:id)
    wg_ids = workgroups.map(&:id)

    # Seeding ~3.15M rows (incl. the 2M-row messages INSERT) exceeds the
    # connection statement timeout, which killed this spec in CI round 4
    # before any assertion ran. Lift the timeout for seeding only; it is
    # restored below, before ANALYZE and before every measured service
    # query / EXPLAIN, so the timing assertions run under the real limit.
    prev_statement_timeout = conn.select_value('SHOW statement_timeout')
    conn.execute('SET statement_timeout = 0')
    # Bulk seeding is a bulk load: it skips the change triggers (as an import would) and the
    # stored metrics are written once with MetricsRefresher.rebuild! below. Marking 200k rows
    # and deleting them again left dead index entries that a live system loses to autovacuum
    # within seconds (round 9: 38 ms of the 260 ms). The seed is committed (no transaction),
    # so this is a session SET, RESET below and in the after hook (SET LOCAL would not hold).
    conn.execute('SET session_replication_role = replica')

    conn.execute <<~SQL
      INSERT INTO public.conversations
        (account_id, inbox_id, contact_id, contact_inbox_id, assignee_id, status, display_id, created_at, updated_at,
         custom_attributes)
      SELECT #{acct_id}, #{pick_sql(inbox_ids)}, #{contact.id}, #{pick_sql(ci_ids)}, #{pick_sql(agent_ids)}, (g % 2), g,
             #{start_sql}, NOW(),
             CASE WHEN g % 10 = 0 THEN jsonb_build_object('campaign_id', 1 + (g / 10) % 5) ELSE '{}'::jsonb END
      FROM generate_series(1, 200000) g;
    SQL

    first_conv_id = Conversation.where(account_id: acct_id).minimum(:id)
    conn.execute <<~SQL
      INSERT INTO omni.queue_entries
        (account_id, conversation_id, workgroup_id, status, priority, assigned_user_id,
         enqueued_at, assigned_at, completed_at, created_at, updated_at)
      SELECT #{acct_id}, #{first_conv_id} + (g - 1), #{pick_sql(wg_ids)}, 'completed', 1, #{pick_sql(agent_ids)},
             #{start_sql}, #{start_sql} + interval '15 seconds', #{start_sql} + interval '3 minutes', NOW(), NOW()
      FROM generate_series(1, 200000) g;
    SQL

    conn.execute <<~SQL
      INSERT INTO public.reporting_events (account_id, inbox_id, conversation_id, user_id, name, value, created_at, updated_at)
      SELECT #{acct_id}, #{pick_sql(inbox_ids)}, #{first_conv_id} + (g - 1), #{pick_sql(agent_ids)}, 'first_response', 35.0,
             #{start_sql} + interval '50 seconds', NOW()
      FROM generate_series(1, 200000) g
      UNION ALL
      SELECT #{acct_id}, #{pick_sql(inbox_ids)}, #{first_conv_id} + (g - 1), #{pick_sql(agent_ids)}, 'conversation_resolved', 600.0,
             #{start_sql} + interval '10 minutes', NOW()
      FROM generate_series(1, 200000) g WHERE g % 2 = 1;
    SQL

    conn.execute <<~SQL
      INSERT INTO omni.conversation_events
        (account_id, conversation_id, actor_user_id, event_type, summary, occurred_at, created_at)
      SELECT #{acct_id}, #{first_conv_id} + (g - 1), #{pick_sql(agent_ids)}, 'assigned', 'Assigned',
             #{start_sql} + interval '15 seconds', NOW()
      FROM generate_series(1, 200000) g
      UNION ALL
      SELECT #{acct_id}, #{first_conv_id} + (g - 1), #{pick_sql(agent_ids)}, 'resolved', 'Resolved',
             #{start_sql} + interval '10 minutes', NOW()
      FROM generate_series(1, 200000) g WHERE g % 2 = 1;
    SQL

    conn.execute <<~SQL
      INSERT INTO public.messages
        (account_id, inbox_id, conversation_id, message_type, content, private, created_at, updated_at)
      SELECT #{acct_id}, #{inbox_id}, #{first_conv_id} + (g % 200000), (g % 2),
             CASE WHEN g % 5000 = 0
               THEN 'مَرْحَبًا أريد متابعة الفَاتُورَة رقم ' || g
               ELSE 'Standard customer message number ' || g
             END,
             FALSE, NOW() - ((g % 30) || ' days')::interval, NOW()
      FROM generate_series(1, 2000000) g;
    SQL

    conn.execute <<~SQL
      INSERT INTO omni.agent_state_logs
        (account_id, user_id, state, started_at, ended_at, duration_sec, created_at, updated_at)
      SELECT #{acct_id}, #{pick_sql(agent_ids)}, CASE WHEN g % 4 = 0 THEN 'not_ready' ELSE 'ready' END,
             NOW() - ((g % 30) || ' days')::interval,
             NOW() - ((g % 30) || ' days')::interval + interval '5 minutes',
             300, NOW(), NOW()
      FROM generate_series(1, 500000) g;
    SQL

    # Orders without their own campaign_ref: analytics.sales_fact takes it from the conversation.
    conn.execute <<~SQL
      INSERT INTO omni.sales_orders
        (account_id, conversation_id, external_order_id, amount_cents, ordered_at, created_at, updated_at)
      SELECT #{acct_id}, #{first_conv_id} + (g - 1), 'SCALE-' || g, 1000, #{start_sql} + interval '1 hour', NOW(), NOW()
      FROM generate_series(1, 30000) g;
    SQL

    msg_ids = conn.select_values("SELECT id FROM public.messages WHERE account_id = #{acct_id} LIMIT 50000")
    conn.execute <<~SQL
      INSERT INTO public.csat_survey_responses
        (account_id, conversation_id, message_id, contact_id, assigned_agent_id, rating, created_at, updated_at)
      SELECT #{acct_id}, #{first_conv_id} + (row_number() OVER () % 200000), m.id, #{contact.id}, #{pick_sql(agent_ids, '(row_number() OVER ())')},
             1 + (row_number() OVER () % 5), NOW() - ((row_number() OVER () % 30) || ' days')::interval, NOW()
      FROM (SELECT unnest(ARRAY[#{msg_ids.join(',')}]) AS id) m;
    SQL

    # Every weekday, and long enough that the shift with its +-4h margin covers the whole day:
    # the adherence figure then always measures two full days of logs. With the default working
    # week it measured one day after a weekend, and none late in the evening.
    shift = Omni::Shift.create!(account: workspace, name: 'Scale Shift', timezone: 'UTC', days_of_week: (0..6).to_a,
                                start_time: '04:00', end_time: '20:00', break_allowance_min: 60)
    agents.each do |member|
      Omni::ShiftSchedule.create!(account: workspace, shift: shift, user: member, effective_from: Date.current - 7.days)
    end

    # The stored metrics are kept up to date by Omni::ReportMetricsRefreshJob
    # every 30 s in production; run it once here, as it would have run after
    # the data arrived (round 9).
    conn.execute('RESET session_replication_role')
    Omni::Reports::MetricsRefresher.rebuild!(account_id: workspace.id)

    # Only the two tables the CI 50332049286 fix targets are vacuumed (their
    # dead versions are what autovacuum removes in production); the rest are
    # just analyzed, so the measurement gets no cleaner heap pages (visibility
    # map, hint bits) than production would have.
    conn.execute('VACUUM ANALYZE omni.report_metrics_dirty, omni.conversation_report_metrics;')
    conn.execute('ANALYZE public.conversations, public.messages, omni.queue_entries, public.reporting_events, ' \
                 'omni.agent_state_logs, public.csat_survey_responses, omni.conversation_events, omni.sales_orders;')

    # Seeding done: restore the real statement timeout before the measured
    # service queries / EXPLAIN below.
    conn.execute("SET statement_timeout = #{conn.quote(prev_statement_timeout)}")

    campaign_sql = 'SELECT campaign_ref, COUNT(*), SUM(amount_cents) FROM analytics.sales_fact ' \
                   "WHERE account_id = #{acct_id} AND ordered_at >= NOW() - INTERVAL '7 days' GROUP BY campaign_ref"
    expect(conn.select_rows(campaign_sql).filter_map(&:first)).not_to be_empty
    _, campaign_ms = run_explain('SALES_FACT_CAMPAIGN_REF', campaign_sql)

    scope = Omni::Reports::ScopeContext.new(account: workspace, user: agent, role: 'admin')
    fts_service = Omni::Reports::TextSearchService.new(scope: scope)
    real_fts_sql = fts_service.build_results_sql(q: 'فاتوره')
    fts_plan, fts_ms = run_explain('TEXT_SEARCH_REAL_SQL', real_fts_sql)

    live_call = -> { Omni::Reports::LivePerformanceService.new(scope: scope).call({ tab: 'overall' }) }
    hist_call = -> { Omni::Reports::HistoricalPerformanceService.new(scope: scope).call({ from: (Date.current - 7.days).iso8601 }) }
    csat_call = -> { Omni::Reports::CsatService.new(scope: scope).call({ from: (Date.current - 7.days).iso8601 }) }
    adh_call = -> { Omni::Reports::AdherenceService.new(scope: scope).call({ from: (Date.current - 1.day).iso8601 }) }

    explain_service('LIVE_PERFORMANCE', &live_call)
    explain_service('HISTORICAL_PERFORMANCE', &hist_call)
    explain_service('ADHERENCE', &adh_call)
    explain_service('CSAT', &csat_call)

    live_ms = measure_median_ms(&live_call)
    hist_ms = measure_median_ms(&hist_call)
    csat_ms = measure_median_ms(&csat_call)
    adh_ms = measure_median_ms(&adh_call)

    summary = [
      "live=#{live_ms.round(1)}", "hist=#{hist_ms.round(1)}", "csat=#{csat_ms.round(1)}",
      "adh=#{adh_ms.round(1)}", "fts=#{fts_ms.round(1)}", "campaign_ref=#{campaign_ms.round(1)}"
    ].join(' ')
    puts "[OMNI_PHASE6_LOAD_MS] #{summary}"
    expect(fts_plan).to include('Bitmap Index Scan on idx_omni_messages_fts_ar_en')
    expect(fts_ms).to be < 300.0
    expect(live_ms).to be < 200.0
    expect(hist_ms).to be < 200.0
    expect(csat_ms).to be < 200.0
    expect(adh_ms).to be < 200.0
    expect(campaign_ms).to be < 200.0
  end
end
