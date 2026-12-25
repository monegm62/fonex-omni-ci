# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Work order R8 (docs/phase-6-work-order-r8.md), backend items.
RSpec.describe 'Omni API v1 — Phase 6 reports, work order R8', type: :request do
  let!(:workspace) do
    Account.create!(name: 'Acme Reports R8').tap do |acct|
      Omni::WorkspaceSetting.create!(account: acct, timezone: 'UTC')
    end
  end
  let!(:web_channel) { Channel::WebWidget.create!(account: workspace, website_url: 'https://r8.example.test') }
  let!(:inbox) { Inbox.create!(account: workspace, name: 'R8 Webchat', channel: web_channel) }
  let(:day) { Date.new(2026, 4, 24) }
  let(:morning) { Time.utc(2026, 4, 24, 9) }
  let(:window) { { from: '2026-04-24', to: '2026-04-24' } }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, name: nil)
    token = OmniJwtTestHelper.build_token(
      'sub' => "sub-#{email}", 'email' => email, 'name' => name || "#{role.capitalize} R8",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def create_conv(name, assignee: nil, team_id: nil, status: :open, created_at: morning)
    contact = Contact.create!(account: workspace, name: name, email: "#{SecureRandom.hex(4)}@example.test")
    contact_inbox = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: contact_inbox,
                         assignee: assignee, team_id: team_id, status: status, created_at: created_at)
  end

  def survey(conv, at:, agent:, rating: nil, feedback: nil)
    message = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                              content_type: :input_csat, content: 'Rate', created_at: at)
    return message unless rating

    CsatSurveyResponse.create!(account: workspace, conversation: conv, message: message, contact: conv.contact,
                               assigned_agent: agent, rating: rating, feedback_message: feedback, created_at: at + 30)
  end

  def state_log(user, state, from, to, reason = nil)
    Omni::AgentStateLog.create!(account: workspace, user: user, state: state, started_at: from, ended_at: to,
                                reason_name_snapshot: reason)
  end

  it 'keeps the CSAT response rate under the reason filter and never comma-splits a reason (B2, B3)' do
    agent, = provision_user(role: 'agent', email: 'r8.b2.ag@demo.local')
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.b2.adm@demo.local')
    conv = create_conv('B2 Customer', assignee: agent)
    survey(conv, at: morning + 60, agent: agent, rating: 5)
    survey(conv, at: morning + 120, agent: agent, rating: 2, feedback: 'Slow, rude staff')
    survey(conv, at: morning + 180, agent: agent)
    survey(conv, at: morning + 240, agent: agent)

    get '/api/omni/v1/reports/csat', params: window, headers: admin_h
    expect(response.parsed_body['kpis']).to include('total_responses' => 2, 'surveys_sent' => 4, 'response_rate_pct' => 50.0)

    get '/api/omni/v1/reports/csat', params: window.merge(dissatisfaction_reason: ['Slow, rude staff']), headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['kpis']).to include('total_responses' => 1, 'surveys_sent' => 4, 'response_rate_pct' => 50.0)

    # A single plain value with a comma is one value, not two.
    get '/api/omni/v1/reports/csat', params: window.merge(dissatisfaction_reason: 'Slow, rude staff'), headers: admin_h
    expect(response.parsed_body['kpis']).to include('total_responses' => 1)
  end

  it 'exports one card through the server and refuses paged tables and unknown cards (F1)' do
    agent, = provision_user(role: 'agent', email: 'r8.f1.ag@demo.local')
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.f1.adm@demo.local')
    conv = create_conv('F1 Customer', assignee: agent)
    survey(conv, at: morning + 60, agent: agent, rating: 5)

    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'distribution'), headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.headers['Content-Type']).to include('text/csv')
    expect(response.headers['X-Omni-Export-Truncated']).to eq('false')
    expect(response.body.lines.first).to include('rating')
    expect(response.body).to start_with("\uFEFF")

    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'responses'), headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'no_such_card'), headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'kpis; DROP'), headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)

    # The Handled table of the Routed tab exports whole through its own card key.
    create_conv('F1 Handled', assignee: agent)
    %w[historical-performance live-performance].each do |slug|
      range = slug == 'live-performance' ? { date: '2026-04-24' } : window
      get "/api/omni/v1/reports/#{slug}/export", params: range.merge(format: 'csv', tab: 'routed', card: 'handled_rows'),
                                                 headers: admin_h
      expect(response).to have_http_status(:ok)
      expect(response.headers['X-Omni-Export-Total']).to eq('2')
      expect(response.body.lines.size).to eq(3)
    end
    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'handled_rows'), headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'scopes the per-agent CSAT to the requested workgroup (B1, B11)' do
    agent, = provision_user(role: 'agent', email: 'r8.b1.ag@demo.local', name: 'B1 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'r8.b1.adm@demo.local')
    manager = Omni::WorkgroupManager.new(account: workspace)
    wg_a = manager.create!(attrs: { name: 'B1 Desk A', priority: 1, member_ids: [agent.id] }, actor: admin)
    wg_b = manager.create!(attrs: { name: 'B1 Desk B', priority: 1, member_ids: [agent.id] }, actor: admin)
    conv_a = create_conv('B1 A', assignee: agent, team_id: wg_a.chatwoot_team_id)
    conv_b = create_conv('B1 B', assignee: agent, team_id: wg_b.chatwoot_team_id)
    survey(conv_a, at: morning + 60, agent: agent, rating: 5)
    survey(conv_b, at: morning + 120, agent: agent, rating: 1)

    get '/api/omni/v1/reports/agents/performance', params: window, headers: admin_h
    row = response.parsed_body['agents'].find { |a| a['user_id'] == agent.id }
    expect(row).to include('avg_csat' => 3.0, 'csat_responses' => 2)

    get '/api/omni/v1/reports/agents/performance', params: window.merge(workgroup_id: wg_a.id), headers: admin_h
    row = response.parsed_body['agents'].find { |a| a['user_id'] == agent.id }
    expect(row).to include('avg_csat' => 5.0, 'csat_responses' => 1)
  end

  it 'reports real amounts, one sale per conversation and one currency on Sales Insights (G5, B4, B5, B6)' do
    agent, = provision_user(role: 'agent', email: 'r8.sales.ag@demo.local')
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.sales.adm@demo.local')
    both, pending, usd, _plain = %w[Both Pending Usd Plain].map { |name| create_conv("Sales #{name}", assignee: agent) }
    Omni::ConversationInsight.create!(account: workspace, conversation: both, classification: 'confirmed_sale',
                                      sales_value_cents: 20_000, currency: 'EGP', extracted_at: morning + 1.day)
    order = lambda do |conv, ref, status, cents, currency|
      Omni::SalesOrder.create!(account: workspace, conversation: conv, inbox: inbox, agent: agent,
                               external_order_id: ref, status: status, amount_cents: cents, currency: currency,
                               ordered_at: morning + 600)
    end
    order.call(both, 'R8-PAID', 'paid', 20_000, 'EGP')
    order.call(pending, 'R8-PENDING', 'pending', 5_000, 'EGP')
    order.call(usd, 'R8-USD', 'paid', 9_900, 'USD')

    get '/api/omni/v1/reports/sales-insights', params: window, headers: admin_h
    expect(response).to have_http_status(:ok)
    body = response.parsed_body
    # B5: the paid order wins over the insight value of the same conversation.
    # B6: the USD sale is not added to the EGP total.
    expect(body['kpis']).to include('gross_revenue_cents' => 20_000, 'currency' => 'EGP',
                                    'minimum_sales_value_cents' => 20_000, 'average_sales_value_cents' => 20_000)
    # G5: every conversation of the window is the denominator.
    expect(body['kpis']).to include('total_conversations' => 4, 'converted_conversations' => 2,
                                    'conversion_rate_pct' => 50.0)
    rows = body['orders']
    # B4: a pending order still shows its real amount.
    expect(rows.find { |r| r['external_order_id'] == 'R8-PENDING' }).to include('amount_cents' => 5_000, 'sales_value_cents' => nil)
    expect(rows.find { |r| r['external_order_id'] == 'R8-USD' }).to include('amount_cents' => 9_900, 'currency' => 'USD')
    expect(rows.find { |r| r['source'] == 'insight' }).to include('amount_cents' => 20_000, 'sales_value_cents' => nil)
  end

  it 'treats an overnight shift as one shift whatever the date range, and pages the details (B7, F14)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.b7.adm@demo.local')
    night, = provision_user(role: 'agent', email: 'r8.b7.night@demo.local', name: 'Night Agent')
    dayer, = provision_user(role: 'agent', email: 'r8.b7.day@demo.local', name: 'Day Agent')
    # Night: Ready 22:00 -> 01:00, Not Ready 01:00 -> 01:30, Ready 01:30 -> 06:00, logout 06:00 the next day.
    state_log(night, 'ready', Time.utc(2026, 4, 24, 22), Time.utc(2026, 4, 25, 1))
    state_log(night, 'not_ready', Time.utc(2026, 4, 25, 1), Time.utc(2026, 4, 25, 1, 30), 'Break')
    state_log(night, 'ready', Time.utc(2026, 4, 25, 1, 30), Time.utc(2026, 4, 25, 6))
    state_log(night, 'offline', Time.utc(2026, 4, 25, 6), Time.utc(2026, 4, 25, 20))
    state_log(dayer, 'ready', Time.utc(2026, 4, 25, 9), Time.utc(2026, 4, 25, 17))
    state_log(dayer, 'offline', Time.utc(2026, 4, 25, 17), Time.utc(2026, 4, 25, 23))

    details = lambda do |from, to, extra = {}|
      get '/api/omni/v1/reports/agents-adherence',
          params: { from: from, to: to, tab: 'adherence_performance' }.merge(extra), headers: admin_h
      expect(response).to have_http_status(:ok)
      response.parsed_body['reference']
    end
    night_shift = { 'name' => 'Night Agent', 'shift_date' => '2026-04-24', 'total_shift_hours' => 8.0,
                    'total_not_ready_min' => 30.0, 'not_ready_count' => 1, 'complete' => true,
                    'shift_start' => '2026-04-24T22:00:00Z', 'shift_end' => '2026-04-25T06:00:00Z' }

    first_day = details.call('2026-04-24', '2026-04-24')['details']
    expect(first_day.size).to eq(1)
    expect(first_day.first).to include(night_shift)

    # The same shift, with the same totals, when the range also covers the next day.
    both_days = details.call('2026-04-24', '2026-04-25')['details']
    expect(both_days.map { |r| [r['name'], r['shift_date']] }).to eq([['Day Agent', '2026-04-25'], ['Night Agent', '2026-04-24']])
    expect(both_days.last).to include(night_shift)

    # Its hours after midnight are not a second shift on the next day.
    second_day = details.call('2026-04-25', '2026-04-25')['details']
    expect(second_day.map { |r| r['name'] }).to eq(['Day Agent'])

    paged = details.call('2026-04-24', '2026-04-25', per_page: 1, page: 2)
    expect(paged['details'].map { |r| r['name'] }).to eq(['Night Agent'])
    expect(paged['pagination']).to eq('page' => 2, 'per_page' => 1, 'total' => 2, 'total_pages' => 2)
  end

  it 'pages the Handled table on its own on the Routed tab (F4)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.f4.adm@demo.local')

    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'routed', page: 1, handled_page: 3),
                                                       headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['pagination']).to include('page' => 1)
    expect(response.parsed_body['handled_pagination']).to include('page' => 3)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'routed', page: 2, handled_page: 4 },
                                                 headers: admin_h
    expect(response.parsed_body['pagination']).to include('page' => 2)
    expect(response.parsed_body['handled_pagination']).to include('page' => 4)
  end

  it 'lets an admin set the CSAT goal and shows it on the CSAT dashboard (B13)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.b13.adm@demo.local')
    _sup, sup_h = provision_user(role: 'supervisor', email: 'r8.b13.sup@demo.local')

    patch "/api/omni/v1/workspaces/#{workspace.id}/csat-goal", params: { csat_goal_pct: 85 }, headers: sup_h
    expect(response).to have_http_status(:forbidden)
    patch "/api/omni/v1/workspaces/#{workspace.id}/csat-goal", params: { csat_goal_pct: 101 }, headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
    patch "/api/omni/v1/workspaces/#{workspace.id}/csat-goal", params: { csat_goal_pct: 0 }, headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)

    patch "/api/omni/v1/workspaces/#{workspace.id}/csat-goal", params: { csat_goal_pct: 85 }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to eq('workspace_id' => workspace.id, 'csat_goal_pct' => 85)

    get '/api/omni/v1/reports/csat', params: window, headers: admin_h
    expect(response.parsed_body['csat_goal_pct']).to eq(85)
    get '/api/omni/v1/workspaces', headers: admin_h
    expect(response.parsed_body['workspaces'].first).to include('csat_goal_pct' => 85)
  end

  it 'offers only recent dissatisfaction reasons as filter options (B10)' do
    agent, = provision_user(role: 'agent', email: 'r8.b10.ag@demo.local')
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.b10.adm@demo.local')
    conv = create_conv('B10 Customer', assignee: agent, created_at: 3.years.ago)
    survey(conv, at: 3.years.ago, agent: agent, rating: 1, feedback: 'Very old reason')
    survey(conv, at: 2.days.ago, agent: agent, rating: 2, feedback: 'Recent reason')

    get '/api/omni/v1/reports/catalog', headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('options', 'dissatisfaction_reasons')).to eq(['Recent reason'])
  end

  it 'keeps a restricted supervisor inside their workgroups on every new query (B1, B9, G5, F1)' do
    agent, = provision_user(role: 'agent', email: 'r8.scope.ag@demo.local', name: 'Scope Agent')
    admin, = provision_user(role: 'admin', email: 'r8.scope.adm@demo.local')
    sup, sup_h = provision_user(role: 'supervisor', email: 'r8.scope.sup@demo.local')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    manager = Omni::WorkgroupManager.new(account: workspace)
    mine = manager.create!(attrs: { name: 'Scope Mine', priority: 1, member_ids: [sup.id, agent.id] }, actor: admin)
    theirs = manager.create!(attrs: { name: 'Scope Theirs', priority: 1, member_ids: [agent.id] }, actor: admin)
    conv_mine = create_conv('Scope Mine Customer', assignee: agent, team_id: mine.chatwoot_team_id)
    conv_theirs = create_conv('Scope Theirs Customer', assignee: agent, team_id: theirs.chatwoot_team_id)
    survey(conv_mine, at: morning + 60, agent: agent, rating: 5)
    survey(conv_theirs, at: morning + 120, agent: agent, rating: 1)
    { conv_mine => ['SCOPE-MINE', 10_000], conv_theirs => ['SCOPE-THEIRS', 7_000] }.each do |conv, (ref, cents)|
      Omni::SalesOrder.create!(account: workspace, conversation: conv, inbox: inbox, agent: agent, external_order_id: ref,
                               status: 'paid', amount_cents: cents, currency: 'EGP', ordered_at: morning + 600)
    end

    get '/api/omni/v1/reports/agents/performance', params: window, headers: sup_h
    row = response.parsed_body['agents'].find { |a| a['user_id'] == agent.id }
    expect(row).to include('avg_csat' => 5.0, 'csat_responses' => 1)

    get '/api/omni/v1/reports/csat', params: window, headers: sup_h
    expect(response.parsed_body['kpis']).to include('total_responses' => 1, 'surveys_sent' => 1, 'response_rate_pct' => 100.0)

    get '/api/omni/v1/reports/sales-insights', params: window, headers: sup_h
    expect(response.parsed_body['kpis']).to include('total_conversations' => 1, 'gross_revenue_cents' => 10_000,
                                                    'conversion_rate_pct' => 100.0)
    expect(response.parsed_body['orders'].pluck('external_order_id')).to eq(['SCOPE-MINE'])

    get '/api/omni/v1/reports/csat/export', params: window.merge(format: 'csv', card: 'by_agent'), headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.body.lines.size).to eq(2)
  end

  it 'keeps a shift through a dropped connection but not through a night away without logout (B7)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.gap.adm@demo.local')
    dropped, = provision_user(role: 'agent', email: 'r8.gap.drop@demo.local', name: 'Dropped Agent')
    home, = provision_user(role: 'agent', email: 'r8.gap.home@demo.local', name: 'Home Agent')
    # Dropped: works overnight, loses the connection for 30 minutes around midnight.
    state_log(dropped, 'ready', Time.utc(2026, 4, 24, 22), Time.utc(2026, 4, 24, 23, 50))
    state_log(dropped, 'disconnected', Time.utc(2026, 4, 24, 23, 50), Time.utc(2026, 4, 25, 0, 20))
    state_log(dropped, 'ready', Time.utc(2026, 4, 25, 0, 20), Time.utc(2026, 4, 25, 6))
    state_log(dropped, 'offline', Time.utc(2026, 4, 25, 6), Time.utc(2026, 4, 25, 20))
    # Home: closes the browser at 23:50 without logging out and is back the next morning.
    state_log(home, 'ready', Time.utc(2026, 4, 24, 14), Time.utc(2026, 4, 24, 23, 50))
    state_log(home, 'disconnected', Time.utc(2026, 4, 24, 23, 50), Time.utc(2026, 4, 25, 9))
    state_log(home, 'ready', Time.utc(2026, 4, 25, 9), Time.utc(2026, 4, 25, 17))
    state_log(home, 'offline', Time.utc(2026, 4, 25, 17), Time.utc(2026, 4, 25, 23))

    get '/api/omni/v1/reports/agents-adherence',
        params: { from: '2026-04-24', to: '2026-04-25', tab: 'adherence_performance' }, headers: admin_h
    rows = response.parsed_body['reference']['details'].map { |r| [r['name'], r['shift_date'], r['total_shift_hours']] }
    expect(rows).to eq([['Dropped Agent', '2026-04-24', 8.0],
                        ['Home Agent', '2026-04-24', 9.83],
                        ['Home Agent', '2026-04-25', 8.0]])
    expect(response.parsed_body['reference']['breaks']).to eq([])
  end

  it 'sends no average for an empty window instead of 0 (F11)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'r8.f11.adm@demo.local')

    get '/api/omni/v1/reports/historical-performance', params: window, headers: admin_h
    expect(response.parsed_body['kpis']).to include('total_conversations' => 0, 'avg_wait_sec' => nil,
                                                    'avg_first_response_sec' => nil, 'avg_handle_time_sec' => nil)
    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24' }, headers: admin_h
    expect(response.parsed_body['kpis']).to include('avg_wait_sec' => nil, 'avg_first_response_sec' => nil)
  end

  it 'counts a routed chat as operational on an open-all-day day and not on a closed day (ponytail review)' do
    admin, admin_h = provision_user(role: 'admin', email: 'r8.ops.adm@demo.local')
    agent, = provision_user(role: 'agent', email: 'r8.ops.ag@demo.local')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Ops Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    inbox.update!(working_hours_enabled: true, timezone: 'UTC')
    # 2026-04-24 is a Friday (closed all day), 2026-04-25 a Saturday (open all day).
    inbox.working_hours.find_by!(day_of_week: 5).update!(closed_all_day: true, open_all_day: false)
    inbox.working_hours.find_by!(day_of_week: 6).update!(closed_all_day: false, open_all_day: true)
    [Time.utc(2026, 4, 24, 3), Time.utc(2026, 4, 25, 3)].each do |at|
      conv = create_conv("Ops #{at.day}", assignee: agent, created_at: at)
      Omni::QueueEntry.create!(account: workspace, conversation: conv, workgroup: wg, status: 'completed', priority: 1,
                               assigned_user_id: agent.id, enqueued_at: at, assigned_at: at + 30, completed_at: at + 600)
    end

    get '/api/omni/v1/reports/historical-performance', params: { from: '2026-04-24', to: '2026-04-25' },
                                                       headers: admin_h
    expect(response.parsed_body['kpis']).to include('routed_conversations' => 2, 'operational_routed_conversations' => 1)
  end
end
