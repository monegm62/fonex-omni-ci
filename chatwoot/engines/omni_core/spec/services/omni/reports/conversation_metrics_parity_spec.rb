# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Work order R7 A5: the analytics fact view and ConversationMetrics are
# generated from one SQL definition (A4), so for every conversation shape
# below both must return identical metric columns, and every report
# service must return the hand-written totals for this data set.
RSpec.describe Omni::Reports::ConversationMetrics do
  let!(:workspace) { Account.create!(name: 'Parity Reports') }
  let!(:web_channel) { Channel::WebWidget.create!(account: workspace, website_url: 'https://parity.example.test') }
  let!(:inbox) { Inbox.create!(account: workspace, name: 'Parity Webchat', channel: web_channel) }
  let!(:agent_one) { User.create!(name: 'Agent One', email: 'parity.one@example.test', password: 'Password1!') }
  let!(:agent_two) { User.create!(name: 'Agent Two', email: 'parity.two@example.test', password: 'Password1!') }
  let!(:team_one) { Team.create!(account: workspace, name: 'Parity Team One') }
  let!(:wg_one) do
    Omni::Workgroup.create!(account: workspace, name: 'Parity WG One', priority: 1, chatwoot_team_id: team_one.id)
  end
  let!(:wg_two) { Omni::Workgroup.create!(account: workspace, name: 'Parity WG Two', priority: 2) }
  let(:t0) { Time.utc(2026, 1, 5, 10, 0, 0) }
  let(:scope) { Omni::Reports::ScopeContext.new(account: workspace, user: agent_one, role: 'admin') }
  let(:window) { { from: '2026-01-05', to: '2026-01-05' } }

  before do
    Omni::WorkspaceMembership.create!(account: workspace, user: agent_one, role: 'agent')
    Omni::WorkspaceMembership.create!(account: workspace, user: agent_two, role: 'agent')
  end

  def create_conv(assignee: nil, team_id: nil, status: :open)
    contact = Contact.create!(account: workspace, name: 'Parity Customer',
                              email: "#{SecureRandom.hex(4)}@example.test")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci,
                         assignee: assignee, team_id: team_id, status: status, created_at: t0)
  end

  def queue(conv, workgroup:, status:, enqueued_at: t0, assigned_at: nil, abandoned_at: nil, completed_at: nil)
    Omni::QueueEntry.create!(account: workspace, conversation: conv, workgroup: workgroup, status: status,
                             priority: 1, enqueued_at: enqueued_at, assigned_at: assigned_at,
                             abandoned_at: abandoned_at, completed_at: completed_at)
  end

  def event(conv, type, at, actor: agent_one)
    Omni::ConversationEvent.record!(account: workspace, conversation: conv, actor: actor,
                                    event_type: type, summary: type, occurred_at: at)
  end

  def reporting(conv, name, value, at)
    ReportingEvent.create!(account: workspace, inbox: inbox, conversation: conv, user: agent_one,
                           name: name, value: value, created_at: at)
  end

  # The ten conversation shapes from work order R7 A5, all created at t0.
  def build_dataset
    convs = {}
    convs[:never_queued] = create_conv
    convs[:resolved] = create_conv(assignee: agent_one, status: :resolved)
    queue(convs[:resolved], workgroup: wg_one, status: 'completed',
                            assigned_at: t0 + 60, completed_at: t0 + 660)
    event(convs[:resolved], 'assigned', t0 + 60)
    event(convs[:resolved], 'resolved', t0 + 660)
    reporting(convs[:resolved], 'first_response', 45.0, t0 + 45)
    reporting(convs[:resolved], 'conversation_resolved', 600.0, t0 + 660)

    build_queued_twice(convs)
    build_abandoned_and_transferred(convs)
    build_manual_reopened_status_team(convs)
    convs
  end

  def build_queued_twice(convs)
    convs[:queued_twice] = create_conv(assignee: agent_two, status: :resolved)
    queue(convs[:queued_twice], workgroup: wg_one, status: 'abandoned', abandoned_at: t0 + 60)
    queue(convs[:queued_twice], workgroup: wg_two, status: 'completed', enqueued_at: t0 + 120,
                                assigned_at: t0 + 180, completed_at: t0 + 780)
    event(convs[:queued_twice], 'assigned', t0 + 180, actor: agent_two)
    event(convs[:queued_twice], 'resolved', t0 + 780, actor: agent_two)
    reporting(convs[:queued_twice], 'first_response', 90.0, t0 + 90)
    reporting(convs[:queued_twice], 'conversation_resolved', 660.0, t0 + 780)
  end

  def build_abandoned_and_transferred(convs)
    convs[:abandoned] = create_conv
    queue(convs[:abandoned], workgroup: wg_one, status: 'abandoned', abandoned_at: t0 + 120)

    build_completed_and_transferred(convs)
  end

  def build_completed_and_transferred(convs)
    convs[:completed_unassigned] = create_conv
    queue(convs[:completed_unassigned], workgroup: wg_one, status: 'completed', completed_at: t0 + 300)

    convs[:transferred] = create_conv(assignee: agent_two, status: :resolved)
    queue(convs[:transferred], workgroup: wg_one, status: 'completed',
                               assigned_at: t0 + 60, completed_at: t0 + 960)
    event(convs[:transferred], 'assigned', t0 + 60)
    event(convs[:transferred], 'transferred_agent', t0 + 360, actor: agent_two)
    event(convs[:transferred], 'resolved', t0 + 960, actor: agent_two)
    reporting(convs[:transferred], 'first_response', 30.0, t0 + 30)
    reporting(convs[:transferred], 'conversation_resolved', 900.0, t0 + 960)
  end

  def build_manual_reopened_status_team(convs)
    convs[:manual_join] = create_conv(assignee: agent_one, status: :resolved)
    event(convs[:manual_join], 'manual_joined', t0 + 120)
    event(convs[:manual_join], 'resolved', t0 + 720)

    build_reopened_and_status(convs)
  end

  def build_reopened_and_status(convs)
    convs[:reopened] = create_conv(assignee: agent_one, status: :resolved)
    queue(convs[:reopened], workgroup: wg_one, status: 'completed',
                            assigned_at: t0 + 60, completed_at: t0 + 1800)
    event(convs[:reopened], 'assigned', t0 + 60)
    event(convs[:reopened], 'resolved', t0 + 660)
    event(convs[:reopened], 'assigned', t0 + 1200)
    event(convs[:reopened], 'resolved', t0 + 1800)
    reporting(convs[:reopened], 'first_response', 50.0, t0 + 50)
    reporting(convs[:reopened], 'conversation_resolved', 600.0, t0 + 660)
    reporting(convs[:reopened], 'conversation_resolved', 1740.0, t0 + 1800)

    build_status_only(convs)
  end

  def build_status_only(convs)
    convs[:status_only] = create_conv(assignee: agent_two, status: :resolved)
    convs[:status_only].update_columns(status_changed_at: t0 + 660)
    queue(convs[:status_only], workgroup: wg_two, status: 'completed',
                               assigned_at: t0 + 60, completed_at: t0 + 660)
    event(convs[:status_only], 'assigned', t0 + 60, actor: agent_two)
    reporting(convs[:status_only], 'first_response', 70.0, t0 + 70)
    reporting(convs[:status_only], 'conversation_resolved', 600.0, t0 + 660)

    build_team_only(convs)
  end

  def build_team_only(convs)
    convs[:team_only] = create_conv(assignee: agent_one, team_id: team_one.id)
    # Chatwoot team-assignment callbacks may clear the assignee; pin it.
    convs[:team_only].update_columns(assignee_id: agent_one.id)
  end

  def metric_rows(sql, binds)
    scope.exec_query(sql, binds).each_with_object({}) { |row, h| h[row['conversation_id'].to_i] = row }
  end

  it 'returns identical metric columns from the view and from ConversationMetrics' do
    convs = build_dataset
    columns = 'conversation_id, is_routed, is_abandoned, is_handled_by_agent, workgroup_id, ' \
              'first_response_sec, resolution_time_sec, handle_time_sec, latest_queue_status'
    view_rows = metric_rows(
      "SELECT #{columns} FROM analytics.conversations_fact WHERE account_id = ?", [workspace.id]
    )
    cte_sql, binds = described_class.base_cte(account_id: workspace.id, start_utc: t0 - 1.day, end_utc: t0 + 1.day)
    base_rows = metric_rows("#{cte_sql} SELECT #{columns} FROM base", binds)

    expect(base_rows.keys).to match_array(convs.values.map(&:id))
    convs.each_value do |conv|
      expect(base_rows[conv.id]).to eq(view_rows[conv.id]), "metric mismatch for conversation #{conv.id}"
    end

    # Hand-written semantics for the shapes that must not drift.
    expect(base_rows[convs[:never_queued].id]['is_routed']).to be(false)
    expect(base_rows[convs[:queued_twice].id]['workgroup_id']).to eq(wg_two.id)
    expect(base_rows[convs[:queued_twice].id]['is_abandoned']).to be(false)
    expect(base_rows[convs[:abandoned].id]['is_abandoned']).to be(true)
    expect(base_rows[convs[:completed_unassigned].id]['is_abandoned']).to be(true)
    expect(base_rows[convs[:transferred].id]['handle_time_sec']).to eq(600.0)
    expect(base_rows[convs[:manual_join].id]['is_routed']).to be(false)
    expect(base_rows[convs[:manual_join].id]['handle_time_sec']).to eq(600.0)
    expect(base_rows[convs[:reopened].id]['resolution_time_sec']).to eq(1740.0)
    expect(base_rows[convs[:reopened].id]['handle_time_sec']).to eq(600.0)
    expect(base_rows[convs[:status_only].id]['handle_time_sec']).to eq(600.0)
    expect(base_rows[convs[:team_only].id]['workgroup_id']).to eq(wg_one.id)
  end

  it 'reads the same metrics from the stored rows as it computes live, also right after a change' do
    convs = build_dataset
    columns = 'conversation_id, is_routed, is_abandoned, is_handled_by_agent, workgroup_id, latest_enqueued_at, ' \
              'first_response_sec, resolution_time_sec, handle_time_sec, latest_queue_status, resolved_at'
    window_args = { account_id: workspace.id, start_utc: t0 - 1.day, end_utc: t0 + 1.day }
    rows = lambda do |builder|
      cte_sql, binds = builder.call(**window_args)
      metric_rows("#{cte_sql} SELECT #{columns} FROM base", binds)
    end
    live = rows.call(described_class.method(:live_base_cte))

    Omni::Reports::MetricsRefresher.drain!(account_id: workspace.id)
    dirty = ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM omni.report_metrics_dirty WHERE account_id = #{workspace.id.to_i}"
    )
    expect(dirty).to eq(0)
    expect(rows.call(described_class.method(:base_cte))).to eq(live)

    # A change after the refresh is exact at once: the conversation is marked
    # and computed live until the next refresh.
    changed = convs[:resolved]
    reporting(changed, 'first_response', 5.0, t0 - 10)
    stored_then_live = rows.call(described_class.method(:base_cte))
    expect(stored_then_live).to eq(rows.call(described_class.method(:live_base_cte)))
    expect(stored_then_live[changed.id]['first_response_sec']).to eq(5.0)
  end

  # CI run 50332049286: the operational (working-hours) flag converted every
  # row's enqueue time to the inbox timezone at read time (a per-row LATERAL,
  # ~100 ms of Historical). The local weekday/minute of the enqueue time is
  # stored instead; it must equal the live conversion, and an inbox timezone
  # change must re-mark the inbox's conversations so it stays exact.
  it 'stores the enqueue weekday and minute in the inbox timezone, exact after a timezone change' do
    convs = build_dataset
    inbox.update!(timezone: 'Asia/Riyadh')
    columns = 'conversation_id, enqueued_local_dow, enqueued_local_minute'
    stored_rows = lambda do
      cte_sql, binds = described_class.base_cte(account_id: workspace.id, start_utc: t0 - 1.day, end_utc: t0 + 1.day)
      metric_rows("#{cte_sql} SELECT #{columns} FROM base", binds)
    end
    live_rows = stored_rows.call

    Omni::Reports::MetricsRefresher.drain!(account_id: workspace.id)
    expect(stored_rows.call).to eq(live_rows)
    # 2026-01-05 10:00 UTC is Monday 13:00 in Riyadh (UTC+3).
    expect(live_rows[convs[:resolved].id]).to include('enqueued_local_dow' => 1, 'enqueued_local_minute' => 780)
    expect(live_rows[convs[:queued_twice].id]).to include('enqueued_local_dow' => 1, 'enqueued_local_minute' => 782)
    expect(live_rows[convs[:never_queued].id]).to include('enqueued_local_dow' => nil, 'enqueued_local_minute' => nil)

    inbox.update!(timezone: 'UTC')
    marked = ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM omni.report_metrics_dirty WHERE account_id = #{workspace.id.to_i}"
    ).to_i
    # Only stored rows with an enqueue time are re-marked: the 7 routed
    # conversations of this data set (see the hand-written totals below).
    expect(marked).to eq(7)
    expect(stored_rows.call[convs[:resolved].id]).to include('enqueued_local_minute' => 600)
    Omni::Reports::MetricsRefresher.drain!(account_id: workspace.id)
    expect(stored_rows.call[convs[:resolved].id]).to include('enqueued_local_minute' => 600)
  end

  it 'returns the hand-written totals from every report service for this data set' do
    convs = build_dataset
    add_labels_csat_and_orders(convs)

    historical = Omni::Reports::HistoricalPerformanceService.new(scope: scope).call(window)
    # avg_wait_sec is the mean latest-queue-entry wait from
    # ConversationMetrics (work order R7 B5 single definition):
    # (60 + 60 + 120 + 300 + 60 + 60 + 60) / 7 = 102.9. The inbox has
    # working hours disabled, so every routed conversation is operational.
    expect(historical[:kpis]).to eq(
      total_conversations: 10, routed_conversations: 7, handled_conversations: 7,
      operational_routed_conversations: 7, resolved_conversations: 6, abandoned_conversations: 2,
      resolution_rate_pct: 60.0, avg_first_response_sec: 57.0, avg_resolution_sec: 900.0,
      avg_handle_time_sec: 600.0, avg_wait_sec: 102.9, avg_operational_wait_sec: 102.9
    )

    agents = Omni::Reports::AgentsPerformanceService.new(scope: scope).call(window)
    expect(agents[:kpis]).to eq(total_agents: 2, total_handled: 7, total_resolved: 6,
                                total_misses: 0, total_tickets: 0)
    one = agents[:agents].find { |a| a[:user_id] == agent_one.id }
    two = agents[:agents].find { |a| a[:user_id] == agent_two.id }
    expect(one).to include(handled: 4, resolved: 3, avg_first_response_sec: 47.5,
                           avg_resolution_sec: 1170.0, avg_handle_time_sec: 600.0)
    expect(two).to include(handled: 3, resolved: 3, avg_first_response_sec: 63.3,
                           avg_resolution_sec: 720.0, avg_handle_time_sec: 600.0)

    labels = Omni::Reports::LabelsReportService.new(scope: scope).call(window)
    expect(labels[:kpis]).to eq(labeled_conversations: 2, total_conversations: 10,
                                unique_labels_used: 2, top_label: 'billing', unlabeled_pct: 80.0)
    billing = labels[:labels].find { |l| l[:slug] == 'billing' }
    expect(billing).to include(conversations_count: 2, pct_of_total: 20.0, resolved_pct: 100.0,
                               avg_resolution_sec: 630.0, avg_handle_time_sec: 600.0)

    csat = Omni::Reports::CsatService.new(scope: scope).call(window)
    expect(csat[:kpis]).to eq(csat_score_pct: 50.0, avg_rating: 3.5, total_responses: 2,
                              surveys_sent: 2, response_rate_pct: 100.0)
    scoped_csat = Omni::Reports::CsatService.new(scope: scope).call(window.merge(workgroup_id: wg_one.id))
    expect(scoped_csat[:kpis][:surveys_sent]).to eq(1)

    sales = Omni::Reports::SalesInsightsService.new(scope: scope).call(window)
    expect(sales[:kpis]).to eq(total_orders: 2, order_rows: 2, converted_orders: 1, gross_revenue_cents: 10_000,
                               avg_order_value_cents: 10_000, minimum_sales_value_cents: 10_000,
                               average_sales_value_cents: 10_000, currency: 'EGP', converted_conversations: 1,
                               total_conversations: 10, conversion_rate_pct: 10.0)
  end

  def add_labels_csat_and_orders(convs)
    billing = Label.create!(account: workspace, title: 'billing', color: '#111111')
    vip = Label.create!(account: workspace, title: 'vip', color: '#222222')
    { billing => [convs[:resolved], convs[:queued_twice]], vip => [convs[:resolved]] }.each do |label, labeled|
      tag = ActsAsTaggableOn::Tag.find_or_create_by!(name: label.title.downcase)
      labeled.each do |conv|
        ActsAsTaggableOn::Tagging.create!(tag: tag, taggable: conv, context: 'labels')
      end
    end

    { convs[:resolved] => 5, convs[:queued_twice] => 2 }.each do |conv, rating|
      message = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                                content_type: :input_csat, content: 'Rate', created_at: t0 + 3600)
      CsatSurveyResponse.create!(account: workspace, conversation: conv, message: message, contact: conv.contact,
                                 assigned_agent: conv.assignee, rating: rating, created_at: t0 + 3660)
    end

    Omni::SalesOrder.create!(account: workspace, conversation: convs[:resolved], external_order_id: 'parity-1',
                             status: 'confirmed', amount_cents: 10_000, currency: 'EGP', ordered_at: t0 + 3600)
    Omni::SalesOrder.create!(account: workspace, conversation: convs[:queued_twice], external_order_id: 'parity-2',
                             status: 'pending', amount_cents: 5000, currency: 'EGP', ordered_at: t0 + 3600)
  end
  # Work order R7 A6: documents the lower-bound limitation of
  # ConversationMetrics. An event dated BEFORE its conversation's
  # created_at (backfilled/imported data) is ignored by the windowed
  # base CTE, while the unbounded fact view still sees it.
  it 'ignores events dated before the conversation was created (documented limitation)' do
    conv = create_conv(assignee: agent_one, status: :resolved)
    queue(conv, workgroup: wg_one, status: 'completed', enqueued_at: t0 - 3600,
                assigned_at: t0 - 3540, completed_at: t0 + 600)
    event(conv, 'assigned', t0 - 3600)
    event(conv, 'resolved', t0 + 600)
    reporting(conv, 'first_response', 999.0, t0 - 1800)

    columns = 'conversation_id, is_routed, workgroup_id, first_response_sec, handle_time_sec'
    view_row = metric_rows(
      "SELECT #{columns} FROM analytics.conversations_fact WHERE account_id = ?", [workspace.id]
    )[conv.id]
    cte_sql, binds = described_class.base_cte(account_id: workspace.id, start_utc: t0, end_utc: t0 + 1.day)
    base_row = metric_rows("#{cte_sql} SELECT #{columns} FROM base", binds)[conv.id]

    # The view sees the backfilled queue entry and events.
    expect(view_row['is_routed']).to be(true)
    expect(view_row['workgroup_id']).to eq(wg_one.id)
    expect(view_row['first_response_sec']).to eq(999.0)
    expect(view_row['handle_time_sec']).to eq(4200.0)

    # The windowed base CTE ignores everything before the window start.
    expect(base_row['is_routed']).to be(false)
    expect(base_row['workgroup_id']).to be_nil
    expect(base_row['first_response_sec']).to be_nil
    expect(base_row['handle_time_sec']).to be_nil
  end
end
