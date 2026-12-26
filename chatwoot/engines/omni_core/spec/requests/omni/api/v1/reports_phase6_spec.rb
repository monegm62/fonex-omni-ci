# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Phase 6 Reports, Adherence, Arabic FTS, Sales Orders & RBAC', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Reports Ph6') }
  let!(:web_channel) { Channel::WebWidget.create!(account: workspace, website_url: 'https://reports.example.test') }
  let!(:inbox) { Inbox.create!(account: workspace, name: 'Main Webchat', channel: web_channel) }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:, name: nil)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => name || "#{role.capitalize} Ph6",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers]
  end

  def create_conv(contact_name:, assignee: nil, team_id: nil, status: :open, created_at: Time.current, conv_inbox: inbox)
    contact = Contact.create!(account: workspace, name: contact_name, email: "#{SecureRandom.hex(4)}@example.test")
    ci = ContactInbox.create!(contact: contact, inbox: conv_inbox, source_id: SecureRandom.hex(6))
    Conversation.create!(
      account: workspace, inbox: conv_inbox, contact: contact, contact_inbox: ci,
      assignee: assignee, team_id: team_id, status: status, created_at: created_at
    )
  end

  it 'reconciles Live/Historical/CSAT/AHT/Labels/Agents metrics, 23:30 Cairo TZ bucketing, and DST days (🟠 1-4, 🟠 6)' do
    admin, admin_h = provision_user(role: 'admin', email: 'rep.adm@demo.local', sub: 'sub-rep-adm', name: 'Admin Rep')
    agent, agent_h = provision_user(role: 'agent', email: 'rep.ag@demo.local', sub: 'sub-rep-ag', name: 'Nadia Agent')

    # Blank timezone rejected (422); valid IANA timezone accepted
    patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: '   ' }, headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)

    patch "/api/omni/v1/workspaces/#{workspace.id}/timezone", params: { timezone: 'Africa/Cairo' }, headers: admin_h
    expect(response).to have_http_status(:ok)

    get '/api/omni/v1/reports/live-performance', headers: agent_h
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/reports/home-summary', headers: agent_h
    expect(response).to have_http_status(:ok)

    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Billing Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )

    # Conversation at 23:30 Africa/Cairo on 2026-04-24 (spring-forward DST day!) -> must bucket to 2026-04-24 hour 23 (🟠 3, 🟠 4)
    cairo_tz = TZInfo::Timezone.get('Africa/Cairo')
    late_cairo = Omni::Shift.safe_local_to_utc(cairo_tz, Date.new(2026, 4, 24), 23, 30)
    c1 = create_conv(contact_name: 'Customer One', assignee: agent, team_id: wg.chatwoot_team_id,
                     status: :resolved, created_at: late_cairo)

    Omni::QueueEntry.create!(
      account: workspace, conversation: c1, workgroup: wg, status: 'completed',
      priority: 1, assigned_user_id: agent.id, enqueued_at: late_cairo,
      assigned_at: late_cairo + 20.seconds, completed_at: late_cairo + 140.seconds
    )
    Omni::ConversationEvent.record!(
      account: workspace, conversation: c1, actor: agent, event_type: 'assigned',
      summary: 'Assigned', occurred_at: late_cairo + 20.seconds
    )
    Omni::ConversationEvent.record!(
      account: workspace, conversation: c1, actor: agent, event_type: 'resolved',
      summary: 'Resolved', occurred_at: late_cairo + 140.seconds
    )
    ReportingEvent.create!(account: workspace, inbox: inbox, conversation: c1, user: agent,
                           name: 'first_response', value: 42.0, created_at: late_cairo + 42.seconds)
    ReportingEvent.create!(account: workspace, inbox: inbox, conversation: c1, user: agent,
                           name: 'conversation_resolved', value: 300.0, created_at: late_cairo + 300.seconds)

    # 2 CSAT surveys sent, 2 responses (one 5-star, one 2-star): filtering by rating=5 keeps response_rate at 100%
    m1 = Message.create!(account: workspace, inbox: inbox, conversation: c1, message_type: :template,
                         content_type: :input_csat, content: 'Rate', created_at: late_cairo + 150.seconds)
    m2 = Message.create!(account: workspace, inbox: inbox, conversation: c1, message_type: :template,
                         content_type: :input_csat, content: 'Rate 2', created_at: late_cairo + 160.seconds)
    CsatSurveyResponse.create!(account: workspace, conversation: c1, message: m1, contact: c1.contact,
                               assigned_agent: agent, rating: 5, created_at: late_cairo + 170.seconds)
    CsatSurveyResponse.create!(account: workspace, conversation: c1, message: m2, contact: c1.contact,
                               assigned_agent: agent, rating: 2, created_at: late_cairo + 180.seconds)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'overall' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['kpis']['total_conversations']).to eq(1)
    expect(response.parsed_body['kpis']['avg_handle_time_sec']).to eq(120.0)
    expect(response.parsed_body['series'].find { |s| s['hour'] == 23 }['total']).to eq(1)

    # Fall-back DST day (2026-10-29 in Africa/Cairo) must not raise AmbiguousTime
    get '/api/omni/v1/reports/live-performance', params: { date: '2026-10-29', tab: 'overall' }, headers: admin_h
    expect(response).to have_http_status(:ok)

    get '/api/omni/v1/reports/csat', params: { from: '2026-04-24', to: '2026-04-24', rating: 5 }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['kpis']['total_responses']).to eq(1)
    expect(response.parsed_body['kpis']['response_rate_pct']).to eq(100.0)
  end

  it 'counts a survey the product sent and the customer answered as sent and answered' do
    _admin, admin_h = provision_user(role: 'admin', email: 'csat.real@demo.local', sub: 'sub-csat-real')
    agent, = provision_user(role: 'agent', email: 'csat.real.ag@demo.local', sub: 'sub-csat-real-ag', name: 'Real Survey Agent')
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'webchat', tag: 'real_csat', brand_label: 'Web')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(csat_survey_enabled: true)
    conversation = create_conv(contact_name: 'Survey Customer', assignee: agent)
    conversation.messages.create!(account: workspace, inbox: inbox, sender: agent, message_type: :outgoing, content: 'Done')
    conversation.resolved!

    Omni::CsatSurveyJob.perform_now(conversation.id, agent.id)
    Omni::Csat::AnswerRecorder.new(conversation.messages.input_csat.sole).record!('satisfied')
    get '/api/omni/v1/reports/csat', headers: admin_h

    expect(response.parsed_body['kpis']).to include('surveys_sent' => 1, 'total_responses' => 1, 'response_rate_pct' => 100.0)
    expect(response.parsed_body['by_agent'].first).to include('name' => 'Real Survey Agent', 'csats' => 1)
  end

  it 'supports Arabic leading-Al FTS, excludes activity messages & private notes, and scopes supervisor catalog & exports (🟡 7)' do
    admin, = provision_user(role: 'admin', email: 'fts.adm@demo.local', sub: 'sub-fts-adm')
    sup, sup_h = provision_user(role: 'supervisor', email: 'fts.sup@demo.local', sub: 'sub-fts-sup')

    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    wg_a = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Scope WG A', priority: 1, member_ids: [sup.id] }, actor: admin
    )
    wg_b = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Scope WG B', priority: 2, member_ids: [admin.id] }, actor: admin
    )
    other_ch = Channel::WebWidget.create!(account: workspace, website_url: 'https://other.example.test')
    other_inbox = Inbox.create!(account: workspace, name: 'Hidden Channel', channel: other_ch)
    Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: wg_a, name: 'Rule A')

    conv_a = create_conv(contact_name: 'Arabic Client A', team_id: wg_a.chatwoot_team_id)
    conv_b = create_conv(contact_name: 'Arabic Client B', team_id: wg_b.chatwoot_team_id, conv_inbox: other_inbox)

    Message.create!(account: workspace, inbox: inbox, conversation: conv_a, message_type: :incoming,
                    content: 'مَرْحَبًا أريد متابعة الفَاتُورَة الآن')
    Message.create!(account: workspace, inbox: inbox, conversation: conv_a, message_type: :activity,
                    content: 'فاتورة نشاط نظام')
    Message.create!(account: workspace, inbox: inbox, conversation: conv_a, message_type: :outgoing,
                    private: true, content: 'ملاحظة خاصة فاتورة سرية')
    Message.create!(account: workspace, inbox: other_inbox, conversation: conv_b, message_type: :incoming,
                    content: 'الفَاتُورَة من مجموعة أخرى')

    # Catalog channels scoped to restricted supervisor's workgroup
    get '/api/omni/v1/reports/catalog', headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['options']['channels'].map { |c| c['id'] }).to eq([inbox.id])

    # Search 'فاتوره' matches 'الفَاتُورَة' (leading ال + tashkeel stripped), excludes activity & private & WG B
    get '/api/omni/v1/reports/text-search', params: { q: 'فاتوره' }, headers: sup_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['kpis']['total_matches']).to eq(1)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'report.text_search')).to exist

    # The same word typed with the article finds the same message.
    get '/api/omni/v1/reports/text-search', params: { q: 'الفاتورة' }, headers: sup_h
    expect(response.parsed_body['kpis']['total_matches']).to eq(1)

    get '/api/omni/v1/reports/text-search', params: { q: 'فاتوره', include_private: 'true' }, headers: sup_h
    expect(response.parsed_body['kpis']['total_matches']).to eq(2)
  end

  it 'caps in-progress shift adherence at now, clips Agents Activity to window, and enforces schedule scope (🟠 7-9, 🟡 6)' do
    admin, admin_h = provision_user(role: 'admin', email: 'adh.adm@demo.local', sub: 'sub-adh-adm')
    sup, sup_h = provision_user(role: 'supervisor', email: 'adh.sup@demo.local', sub: 'sub-adh-sup')
    in_agent, = provision_user(role: 'agent', email: 'adh.ag1@demo.local', sub: 'sub-adh-ag1', name: 'In Scope Agent')
    out_agent, = provision_user(role: 'agent', email: 'adh.ag2@demo.local', sub: 'sub-adh-ag2', name: 'Out Scope Agent')
    foreign_user = User.create!(name: 'Foreign User', email: 'foreign@other.local', password: 'Password123!')

    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Sup WG', priority: 1, member_ids: [sup.id, in_agent.id] }, actor: admin
    )

    # Shift in progress: started 2 hours ago, ends 6 hours from now (8h total) -> 2h ready must be 100% adherence (🟠 7)
    now_utc = Time.current.utc.change(sec: 0)
    s_start = (now_utc - 2.hours).strftime('%H:%M')
    s_end = (now_utc + 6.hours).strftime('%H:%M')
    post '/api/omni/v1/reports/shifts', params: {
      name: 'Live Shift', timezone: 'UTC', start_time: s_start, end_time: s_end,
      break_allowance_min: 30, days_of_week: [0, 1, 2, 3, 4, 5, 6]
    }, headers: admin_h
    expect(response).to have_http_status(:created)
    shift_id = response.parsed_body['shift']['id']

    # Restricted supervisor cannot schedule out_agent (403); foreign_user rejected (422)
    post '/api/omni/v1/reports/shift-schedules', params: {
      shift_id: shift_id, user_id: out_agent.id, effective_from: Date.current.iso8601
    }, headers: sup_h
    expect(response).to have_http_status(:forbidden)

    post '/api/omni/v1/reports/shift-schedules', params: {
      shift_id: shift_id, user_id: foreign_user.id, effective_from: Date.current.iso8601
    }, headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)

    post '/api/omni/v1/reports/shift-schedules', params: {
      shift_id: shift_id, user_id: in_agent.id, effective_from: (Date.current - 1.day).iso8601
    }, headers: sup_h
    expect(response).to have_http_status(:created)

    # Ready log started 3 days ago and still open -> Adherence is 100% (capped at now), Activity clipped to 1 day (🟠 8)
    Omni::AgentStateLog.create!(
      account: workspace, user: in_agent, state: 'ready',
      started_at: now_utc - 3.days, ended_at: nil
    )

    shift_date = (now_utc - 2.hours).to_date
    get '/api/omni/v1/reports/agents-adherence', params: { from: shift_date.iso8601, to: shift_date.iso8601 }, headers: sup_h
    expect(response).to have_http_status(:ok)
    row = response.parsed_body['agents'].find { |r| r['user_id'] == in_agent.id }
    expect(row['adherence_pct']).to eq(100.0)

    yesterday = (Date.current - 1.day).iso8601
    get '/api/omni/v1/reports/agents/activity', params: { from: yesterday, to: yesterday }, headers: sup_h
    expect(response).to have_http_status(:ok)
    act = response.parsed_body['agents'].find { |r| r['user_id'] == in_agent.id }
    expect(act['ready_sec']).to eq(86_400)
  end

  it 'validates tenant isolation, input format, and idempotency on POST /sales-orders and exports > 100 rows (🔴 1-2, 🟠 5, 🟠 10)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'sales.adm@demo.local', sub: 'sub-sales-adm')
    other_ws = Account.create!(name: 'Other Tenant')
    other_contact = Contact.create!(account: other_ws, name: 'Secret Contact')
    other_user = User.create!(name: 'Secret Agent', email: 'secret@other.local', password: 'Password123!')

    post '/api/omni/v1/reports/sales-api-key', headers: admin_h
    api_key = response.parsed_body['api_key']

    # Cross-tenant contact_id / agent_id rejected with 422 (🔴 2)
    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-LEAK', source_platform: 'shopify', amount_cents: 1000, contact_id: other_contact.id
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:unprocessable_entity)

    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-LEAK-2', source_platform: 'shopify', amount_cents: 1000, agent_id: other_user.id
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:unprocessable_entity)

    # Strict amount_cents & ISO-4217 currency validation (🟠 10)
    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-BAD-AMT', source_platform: 'shopify', amount_cents: '12.5', currency: 'USD'
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:unprocessable_entity)

    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-BAD-CUR', source_platform: 'shopify', amount_cents: 500, currency: 'US'
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:unprocessable_entity)

    # Valid upsert via API key (201 then 200)
    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-OK', source_platform: 'shopify', status: 'paid', currency: 'usd', amount_cents: 15_000
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:created)

    post '/api/omni/v1/sales-orders', params: {
      external_order_id: 'ORD-OK', source_platform: 'shopify', status: 'paid', currency: 'USD', amount_cents: 18_000
    }, headers: { 'X-Omni-Api-Key' => api_key }
    expect(response).to have_http_status(:ok)

    # Export > 100 rows returns all 105 rows (not truncated to 25) (🟠 5)
    105.times { |idx| create_conv(contact_name: "Export Visitor #{idx}") }
    get '/api/omni/v1/reports/live-performance/export', params: { format: 'csv', tab: 'overall' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.headers['X-Omni-Export-Total'].to_i).to eq(105)
    expect(response.headers['X-Omni-Export-Exported'].to_i).to eq(105)
    expect(response.headers['X-Omni-Export-Truncated']).to eq('false')
    expect(response.body.lines.count).to eq(106)
  end

  it 'filters reference dashboards by session, day hour, platform, dissatisfaction reason and sales insight fields (R7 B1)' do
    agent, = provision_user(role: 'agent', email: 'b1.ag@demo.local', sub: 'sub-b1-ag', name: 'B1 Agent')
    _admin, admin_h = provision_user(role: 'admin', email: 'b1.adm@demo.local', sub: 'sub-b1-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')

    cairo_tz = TZInfo::Timezone.get('Africa/Cairo')
    morning = Omni::Shift.safe_local_to_utc(cairo_tz, Date.new(2026, 4, 24), 9, 15)
    conv = create_conv(contact_name: 'B1 Customer', assignee: agent, created_at: morning)
    other = create_conv(contact_name: 'B1 Other', created_at: morning + 3.hours)
    Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :incoming,
                    content: 'invoice question', created_at: morning + 60.seconds)
    survey = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                             content_type: :input_csat, content: 'Rate', created_at: morning + 120.seconds)
    CsatSurveyResponse.create!(account: workspace, conversation: conv, message: survey, contact: conv.contact,
                               assigned_agent: agent, rating: 2, feedback_message: 'Slow response',
                               created_at: morning + 180.seconds)
    Omni::SalesOrder.create!(
      account: workspace, conversation: conv, inbox: inbox, agent: agent,
      external_order_id: 'B1-ORD', source_platform: 'shopify', status: 'paid',
      amount_cents: 5000, ordered_at: morning,
      metadata: { 'type' => 'confirmed_sale', 'root_cause' => 'price', 'lead_score' => '80' }
    )
    window = { from: '2026-04-24', to: '2026-04-24' }

    get '/api/omni/v1/reports/historical-performance', params: window.merge(session_id: conv.display_id), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(1)
    get '/api/omni/v1/reports/historical-performance', params: window.merge(day_hour: 9), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(1)
    get '/api/omni/v1/reports/historical-performance', params: window.merge(platform: 'Channel::WebWidget'), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(2)

    get '/api/omni/v1/reports/csat', params: window.merge(dissatisfaction_reason: 'Slow response'), headers: admin_h
    expect(response.parsed_body['kpis']['total_responses']).to eq(1)
    get '/api/omni/v1/reports/csat', params: window.merge(session_id: other.display_id), headers: admin_h
    expect(response.parsed_body['kpis']['total_responses']).to eq(0)

    get '/api/omni/v1/reports/sales-insights',
        params: window.merge(type: 'confirmed_sale', root_cause: 'price', lead_score: '80'), headers: admin_h
    expect(response.parsed_body['kpis']['total_orders']).to eq(1)
    get '/api/omni/v1/reports/sales-insights', params: window.merge(type: 'abandoned'), headers: admin_h
    expect(response.parsed_body['kpis']['total_orders']).to eq(0)

    get '/api/omni/v1/reports/text-search', params: window.merge(session_id: conv.display_id), headers: admin_h
    expect(response.parsed_body['kpis']['total_matches']).to eq(1)

    get '/api/omni/v1/reports/catalog', headers: admin_h
    options = response.parsed_body['options']
    expect(options['dissatisfaction_reasons']).to eq(['Slow response'])
    expect(options['sales_types']).to eq(['confirmed_sale'])
    expect(options['sales_root_causes']).to eq(['price'])
    expect(options['sales_lead_scores']).to eq(['80'])
  end

  it 'validates and echoes the reference tab parameter on Historical, CSAT and Adherence (R7 B2)' do
    _admin, admin_h = provision_user(role: 'admin', email: 'b2.adm@demo.local', sub: 'sub-b2-adm')

    get '/api/omni/v1/reports/historical-performance', params: { tab: 'routed' }, headers: admin_h
    expect(response.parsed_body['tab']).to eq('routed')
    get '/api/omni/v1/reports/historical-performance', params: { tab: 'bogus' }, headers: admin_h
    expect(response.parsed_body['tab']).to eq('overall')
    get '/api/omni/v1/reports/csat', params: { tab: 'agents' }, headers: admin_h
    expect(response.parsed_body['tab']).to eq('agents')
    get '/api/omni/v1/reports/agents-adherence', params: { tab: 'not_ready_breakdown' }, headers: admin_h
    expect(response.parsed_body['tab']).to eq('not_ready_breakdown')
  end

  it 'returns the B5 chart series with real data on Historical, Live, CSAT and Labels (R7 B5)' do
    agent, = provision_user(role: 'agent', email: 'b5.ag@demo.local', sub: 'sub-b5-ag', name: 'B5 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'b5.adm@demo.local', sub: 'sub-b5-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    inbox.update!(working_hours_enabled: true, timezone: 'Africa/Cairo')
    (0..6).each do |dow|
      WorkingHour.find_or_initialize_by(inbox: inbox, day_of_week: dow)
                 .update!(open_hour: 9, open_minutes: 0, close_hour: 17, close_minutes: 0,
                          closed_all_day: false, open_all_day: false)
    end
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'B5 Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    cairo = TZInfo::Timezone.get('Africa/Cairo')
    at = ->(date, hour) { Omni::Shift.safe_local_to_utc(cairo, date, hour, 0) }
    build = lambda do |created:, status:, queue_status:, wait:, assignee: nil|
      conv = create_conv(contact_name: 'B5 Customer', assignee: assignee, status: status, created_at: created)
      Omni::QueueEntry.create!(
        account: workspace, conversation: conv, workgroup: wg, status: queue_status, priority: 1,
        enqueued_at: created,
        assigned_at: queue_status == 'abandoned' ? nil : created + wait,
        abandoned_at: queue_status == 'abandoned' ? created + wait : nil,
        completed_at: queue_status == 'completed' ? created + wait + 600 : nil
      )
      conv
    end
    # A: inside working hours, resolved. B: 20:00 outside working hours,
    # abandoned. C: next week/month, inside working hours, resolved.
    conv_a = build.call(created: at.call(Date.new(2026, 4, 24), 10), status: :resolved,
                        queue_status: 'completed', wait: 60, assignee: agent)
    conv_b = build.call(created: at.call(Date.new(2026, 4, 24), 20), status: :open,
                        queue_status: 'abandoned', wait: 120)
    conv_c = build.call(created: at.call(Date.new(2026, 5, 2), 10), status: :resolved,
                        queue_status: 'completed', wait: 30, assignee: agent)
    [conv_a, conv_c].each do |conv|
      Omni::ConversationEvent.record!(account: workspace, conversation: conv, actor: agent,
                                      event_type: 'resolved', summary: 'Resolved', occurred_at: conv.created_at + 660)
    end
    2.times do
      Omni::ConversationEvent.record!(account: workspace, conversation: conv_a, actor: agent,
                                      event_type: 'handover_timeout', summary: 'Missed', occurred_at: conv_a.created_at + 30)
    end
    { conv_a => [5, 'Great'], conv_b => [2, 'Slow response'], conv_c => [4, nil] }.each do |conv, (rating, feedback)|
      survey = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                               content_type: :input_csat, content: 'Rate', created_at: conv.created_at + 700)
      CsatSurveyResponse.create!(account: workspace, conversation: conv, message: survey, contact: conv.contact,
                                 assigned_agent: agent, rating: rating, feedback_message: feedback,
                                 created_at: conv.created_at + 800)
    end
    billing = Label.create!(account: workspace, title: 'billing', color: '#111111')
    tag = ActsAsTaggableOn::Tag.find_or_create_by!(name: billing.title.downcase)
    [conv_a, conv_b].each { |conv| ActsAsTaggableOn::Tagging.create!(tag: tag, taggable: conv, context: 'labels') }

    window = { from: '2026-04-20', to: '2026-05-03' }
    get '/api/omni/v1/reports/historical-performance', params: window, headers: admin_h
    hist = response.parsed_body
    expect(hist['kpis']).to include('routed_conversations' => 3, 'handled_conversations' => 2,
                                    'operational_routed_conversations' => 2,
                                    'avg_wait_sec' => 70.0, 'avg_operational_wait_sec' => 45.0)
    expect(hist['trends']['daily'].find { |r| r['bucket'] == '2026-04-24' })
      .to include('total' => 2, 'routed' => 2, 'resolved' => 1, 'abandoned' => 1)
    expect(hist['trends']['weekly'].map { |r| [r['bucket'], r['total']] })
      .to eq([['2026-04-20', 2], ['2026-04-27', 1]])
    expect(hist['trends']['monthly'].map { |r| [r['bucket'], r['total']] })
      .to eq([['2026-04-01', 2], ['2026-05-01', 1]])
    expect(hist['by_platform'].first).to include('name' => 'Channel::WebWidget', 'total' => 3, 'routed' => 3)
    expect(hist['by_day_hour'].find { |r| r['hour'] == 10 }).to include('total' => 2)
    expect(hist['by_day_hour'].find { |r| r['hour'] == 20 }).to include('total' => 1, 'abandoned' => 1)
    expect(hist['by_channel'].first).to include('abandoned' => 1, 'avg_wait_sec' => 70.0)

    # Each tab computes only the series it shows (review of phases 4-6 H1):
    # the abandoned series come with the Abandoned tab, the Metrics
    # Performance series with the Metrics tab.
    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'abandoned'), headers: admin_h
    hist = response.parsed_body
    expect(hist['abandoned_trends']['daily']).to eq([{ 'bucket' => '2026-04-24', 'abandoned' => 1 }])
    expect(hist['abandoned_trends']['monthly']).to eq([{ 'bucket' => '2026-04-01', 'abandoned' => 1 }])
    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'metrics'), headers: admin_h
    hist = response.parsed_body
    expect(hist['metrics_monthly'].map { |r| [r['bucket'], r['avg_wait_sec']] })
      .to eq([['2026-04-01', 60.0], ['2026-05-01', 30.0]])
    expect(hist['by_workgroup'].first).to include('name' => 'B5 Desk', 'avg_operational_wait_sec' => 45.0)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'overall' }, headers: admin_h
    expect(response.parsed_body['kpis']).to include('avg_wait_sec' => 90.0, 'misses_count' => 2,
                                                    'misses_impacted_count' => 1)
    expect(response.parsed_body['series'].find { |r| r['hour'] == 20 }).to include('abandoned' => 1)

    get '/api/omni/v1/reports/csat', params: window, headers: admin_h
    csat = response.parsed_body
    expect(csat['by_platform'].first).to include('name' => 'Channel::WebWidget', 'csats' => 2, 'dsats' => 1,
                                                 'csat_score_pct' => 66.7)
    expect(csat['by_channel'].first).to include('name' => 'Main Webchat', 'csat_score_pct' => 66.7)
    expect(csat['csat_goal_pct']).to eq(80) # R7 C7 workspace goal line, default 80
    expect(csat['by_agent'].first).to include('name' => 'B5 Agent', 'csats' => 2, 'dsats' => 1)
    expect(csat['dissatisfaction_reasons']).to eq([{ 'reason' => 'Slow response', 'count' => 1 }])
    expect(csat['trends']['monthly'].map { |r| [r['bucket'], r['csat_score_pct']] })
      .to eq([['2026-04-01', 50.0], ['2026-05-01', 100.0]])
    dissatisfied = csat['responses'].find { |r| r['rating'] == 2 }
    expect(dissatisfied).to include('platform' => 'Channel::WebWidget',
                                    'dissatisfaction_reason' => 'Slow response')
    expect(dissatisfied['sent_at']).to be_present

    get '/api/omni/v1/reports/conversations-labels', params: window, headers: admin_h
    labels = response.parsed_body
    expect(labels['labels_by_platform'])
      .to eq([{ 'title' => 'billing', 'platform' => 'Channel::WebWidget', 'conversations_count' => 2 }])
    expect(labels['pagination']['total']).to eq(2)
    expect(labels['sessions'].first).to include('label' => 'billing', 'platform' => 'Channel::WebWidget',
                                                'channel_name' => 'Main Webchat', 'workgroup_name' => 'B5 Desk')
  end

  it 'returns Live breakdown series and the operational split (R7 B9)' do
    agent, = provision_user(role: 'agent', email: 'b9.ag@demo.local', sub: 'sub-b9-ag', name: 'B9 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'b9.adm@demo.local', sub: 'sub-b9-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    inbox.update!(working_hours_enabled: true, timezone: 'Africa/Cairo')
    (0..6).each do |dow|
      WorkingHour.find_or_initialize_by(inbox: inbox, day_of_week: dow)
                 .update!(open_hour: 9, open_minutes: 0, close_hour: 17, close_minutes: 0,
                          closed_all_day: false, open_all_day: false)
    end
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'B9 Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    cairo = TZInfo::Timezone.get('Africa/Cairo')
    at = ->(hour) { Omni::Shift.safe_local_to_utc(cairo, Date.new(2026, 4, 24), hour, 0) }
    # A: 10:00 inside working hours, resolved, wait 60s. B: 20:00 outside
    # working hours, abandoned, wait 120s. Both routed on the same queue.
    conv_a = create_conv(contact_name: 'B9 Inside', assignee: agent, status: :resolved, created_at: at.call(10))
    conv_b = create_conv(contact_name: 'B9 Outside', status: :open, created_at: at.call(20))
    Omni::QueueEntry.create!(account: workspace, conversation: conv_a, workgroup: wg, status: 'completed',
                             priority: 1, enqueued_at: at.call(10), assigned_at: at.call(10) + 60,
                             completed_at: at.call(10) + 660)
    Omni::QueueEntry.create!(account: workspace, conversation: conv_b, workgroup: wg, status: 'abandoned',
                             priority: 1, enqueued_at: at.call(20), abandoned_at: at.call(20) + 120)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'routed' }, headers: admin_h
    live = response.parsed_body
    expect(live['kpis']).to include('routed_conversations' => 2, 'operational_routed_conversations' => 1,
                                    'avg_wait_sec' => 90.0, 'avg_operational_wait_sec' => 60.0)
    expect(live['by_platform'].first).to include('name' => 'Channel::WebWidget', 'total' => 2,
                                                 'routed' => 2, 'resolved' => 1, 'abandoned' => 1)
    expect(live['by_channel'].first).to include('name' => 'Main Webchat', 'total' => 2,
                                                'avg_wait_sec' => 90.0, 'avg_operational_wait_sec' => 60.0)
    expect(live['by_workgroup'].first).to include('name' => 'B9 Desk', 'total' => 2,
                                                  'avg_operational_wait_sec' => 60.0)
    expect(live['by_day_hour'].find { |r| r['hour'] == 10 })
      .to include('total' => 1, 'avg_wait_sec' => 60.0, 'avg_operational_wait_sec' => 60.0)
    expect(live['by_day_hour'].find { |r| r['hour'] == 20 })
      .to include('total' => 1, 'abandoned' => 1, 'avg_wait_sec' => 120.0)
  end

  it 'returns Live Agent Score Board, Handled details and routing cells (R7 B10)' do
    agent, = provision_user(role: 'agent', email: 'b10.ag@demo.local', sub: 'sub-b10-ag', name: 'B10 Agent')
    other, = provision_user(role: 'agent', email: 'b10.other@demo.local', sub: 'sub-b10-other', name: 'B10 Other')
    admin, admin_h = provision_user(role: 'admin', email: 'b10.adm@demo.local', sub: 'sub-b10-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    inbox.update!(working_hours_enabled: true, timezone: 'Africa/Cairo')
    (0..6).each do |dow|
      WorkingHour.find_or_initialize_by(inbox: inbox, day_of_week: dow)
                 .update!(open_hour: 9, open_minutes: 0, close_hour: 17, close_minutes: 0,
                          closed_all_day: false, open_all_day: false)
    end
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'B10 Desk', priority: 1, member_ids: [agent.id, other.id] }, actor: admin
    )
    cairo = TZInfo::Timezone.get('Africa/Cairo')
    t0 = Omni::Shift.safe_local_to_utc(cairo, Date.new(2026, 4, 24), 10, 0)
    conv = create_conv(contact_name: 'B10 Customer', assignee: agent, status: :resolved, created_at: t0)
    conv.update!(first_reply_created_at: t0 + 90)
    Omni::QueueEntry.create!(account: workspace, conversation: conv, workgroup: wg, status: 'completed',
                             priority: 1, enqueued_at: t0, assigned_at: t0 + 60, completed_at: t0 + 660)
    # Routing path: assigned to Other, missed by Other, then assigned to
    # Agent, who transfers once, snoozes 5 minutes and resolves.
    [['assigned', other, 10], ['handover_timeout', other, 40], ['assigned', agent, 60],
     ['transferred_agent', agent, 120], ['snoozed', agent, 180], ['unsnoozed', agent, 480],
     ['resolved', agent, 660]].each do |type, actor, offset|
      Omni::ConversationEvent.record!(account: workspace, conversation: conv, actor: actor,
                                      event_type: type, summary: type, occurred_at: t0 + offset)
    end
    survey = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                             content_type: :input_csat, content: 'Rate', created_at: t0 + 700)
    CsatSurveyResponse.create!(account: workspace, conversation: conv, message: survey, contact: conv.contact,
                               assigned_agent: agent, rating: 4, created_at: t0 + 800)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'routed' }, headers: admin_h
    live = response.parsed_body
    board = live['by_agent'].find { |r| r['name'] == 'B10 Agent' }
    expect(board).to include('total' => 1, 'resolved' => 1, 'missed_count' => 0,
                             'transferred_count' => 1, 'avg_csat' => 4.0)
    handled = live['handled_rows'].first
    expect(handled).to include('session_id' => conv.display_id, 'wait_sec' => 60.0,
                               'agent_frt_sec' => 30.0, 'wh_queued' => true,
                               'routing_path_agents' => 'B10 Other -> B10 Agent', 'assign_count' => 2,
                               'missed_routing_path_agents' => 'B10 Other', 'misses_count' => 1,
                               'snooze_sec' => 300.0, 'csat_score' => 4)
    expect(live['handled_pagination']['total']).to eq(1)
    expect(live['rows'].first).to include('assign_count' => 2, 'misses_count' => 1)

    get '/api/omni/v1/reports/live-performance', params: { date: '2026-04-24', tab: 'misses' }, headers: admin_h
    expect(response.parsed_body['rows'].first)
      .to include('missed_routing_path_agents' => 'B10 Other', 'misses_count' => 1)
  end

  it 'returns Historical event scalars and Agent Score Board extras (R7 B11)' do
    agent, = provision_user(role: 'agent', email: 'b11.ag@demo.local', sub: 'sub-b11-ag', name: 'B11 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'b11.adm@demo.local', sub: 'sub-b11-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'B11 Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    cairo = TZInfo::Timezone.get('Africa/Cairo')
    t0 = Omni::Shift.safe_local_to_utc(cairo, Date.new(2026, 4, 24), 10, 0)
    conv = create_conv(contact_name: 'B11 Customer', assignee: agent, status: :resolved, created_at: t0)
    Omni::QueueEntry.create!(account: workspace, conversation: conv, workgroup: wg, status: 'completed',
                             priority: 1, enqueued_at: t0, assigned_at: t0 + 60, completed_at: t0 + 660)
    # Two misses on one conversation (impacted = 1), one transfer and one
    # manual join, all by the same agent.
    [['handover_timeout', 10], ['handover_timeout', 40], ['transferred_agent', 120],
     ['manual_joined', 180], ['resolved', 660]].each do |type, offset|
      Omni::ConversationEvent.record!(account: workspace, conversation: conv, actor: agent,
                                      event_type: type, summary: type, occurred_at: t0 + offset)
    end
    survey = Message.create!(account: workspace, inbox: inbox, conversation: conv, message_type: :template,
                             content_type: :input_csat, content: 'Rate', created_at: t0 + 700)
    CsatSurveyResponse.create!(account: workspace, conversation: conv, message: survey, contact: conv.contact,
                               assigned_agent: agent, rating: 5, created_at: t0 + 800)

    window = { from: '2026-04-20', to: '2026-04-30' }
    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'routed'), headers: admin_h
    hist = response.parsed_body
    expect(hist['kpis']).to include('misses_count' => 2, 'misses_impacted_count' => 1,
                                    'transfers_count' => 1, 'manual_joined_count' => 1)
    board = hist['by_agent'].find { |r| r['name'] == 'B11 Agent' }
    expect(board).to include('total' => 1, 'missed_count' => 2, 'transferred_count' => 1, 'avg_csat' => 5.0)

    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'manual_joined'), headers: admin_h
    expect(response.parsed_body['kpis']).to include('manual_joined_count' => 1)

    # Overall does not pay for the event scan: no event KPI keys.
    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'overall'), headers: admin_h
    expect(response.parsed_body['kpis']).not_to have_key('misses_count')
  end

  it 'returns Historical detail tables per tab with pagination (R7 B12)' do
    agent, = provision_user(role: 'agent', email: 'b12.ag@demo.local', sub: 'sub-b12-ag', name: 'B12 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'b12.adm@demo.local', sub: 'sub-b12-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'B12 Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    cairo = TZInfo::Timezone.get('Africa/Cairo')
    t0 = Omni::Shift.safe_local_to_utc(cairo, Date.new(2026, 4, 24), 10, 0)
    handled = create_conv(contact_name: 'B12 Handled', assignee: agent, status: :resolved, created_at: t0)
    handled.update!(first_reply_created_at: t0 + 90)
    Omni::QueueEntry.create!(account: workspace, conversation: handled, workgroup: wg, status: 'completed',
                             priority: 1, enqueued_at: t0, assigned_at: t0 + 60, completed_at: t0 + 660)
    abandoned = create_conv(contact_name: 'B12 Abandoned', status: :open, created_at: t0 + 3600)
    Omni::QueueEntry.create!(account: workspace, conversation: abandoned, workgroup: wg, status: 'abandoned',
                             priority: 1, enqueued_at: t0 + 3600, abandoned_at: t0 + 3720)
    [['assigned', 60], ['handover_timeout', 30], ['transferred_agent', 120],
     ['manual_joined', 180], ['resolved', 660]].each do |type, offset|
      Omni::ConversationEvent.record!(account: workspace, conversation: handled, actor: agent,
                                      event_type: type, summary: type, occurred_at: t0 + offset)
    end
    survey = Message.create!(account: workspace, inbox: inbox, conversation: handled, message_type: :template,
                             content_type: :input_csat, content: 'Rate', created_at: t0 + 700)
    CsatSurveyResponse.create!(account: workspace, conversation: handled, message: survey,
                               contact: handled.contact, assigned_agent: agent, rating: 3,
                               created_at: t0 + 800)
    window = { from: '2026-04-20', to: '2026-04-30' }

    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'routed'), headers: admin_h
    hist = response.parsed_body
    expect(hist['pagination']['total']).to eq(2)
    expect(hist['rows'].map { |r| r['session_id'] }).to contain_exactly(handled.display_id, abandoned.display_id)
    expect(hist['handled_pagination']['total']).to eq(1)
    expect(hist['handled_rows'].first).to include('session_id' => handled.display_id, 'wait_sec' => 60.0,
                                                  'agent_frt_sec' => 30.0, 'csat_score' => 3,
                                                  'routing_path_agents' => 'B12 Agent', 'assign_count' => 1)

    { 'misses' => 'handover_timeout', 'transfers' => 'transferred_agent',
      'manual_joined' => 'manual_joined' }.each do |tab, event_type|
      get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: tab), headers: admin_h
      body = response.parsed_body
      expect(body['pagination']['total']).to eq(1)
      expect(body['rows'].first).to include('event_type' => event_type, 'session_id' => handled.display_id)
    end

    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'abandoned'), headers: admin_h
    expect(response.parsed_body['rows'].map { |r| r['session_id'] }).to eq([abandoned.display_id])
    expect(response.parsed_body['pagination']['total']).to eq(1)

    # Overall pays nothing for detail rows.
    get '/api/omni/v1/reports/historical-performance', params: window.merge(tab: 'overall'), headers: admin_h
    expect(response.parsed_body['rows']).to eq([])
    expect(response.parsed_body['pagination']['total']).to eq(0)
  end

  it 'builds the reference adherence model with three threshold statuses and admin settings (R7 B6)' do
    admin, admin_h = provision_user(role: 'admin', email: 'b6.adm@demo.local', sub: 'sub-b6-adm')
    _sup, sup_h = provision_user(role: 'supervisor', email: 'b6.sup@demo.local', sub: 'sub-b6-sup')
    within, = provision_user(role: 'agent', email: 'b6.within@demo.local', sub: 'sub-b6-within', name: 'Within Agent')
    warning, = provision_user(role: 'agent', email: 'b6.warn@demo.local', sub: 'sub-b6-warn', name: 'Warning Agent')
    exceeded, = provision_user(role: 'agent', email: 'b6.exc@demo.local', sub: 'sub-b6-exc', name: 'Exceeded Agent')
    expect(admin).to be_present

    at = ->(hour, min = 0, day = 24) { Time.utc(2026, 4, day, hour, min) }
    log = lambda do |user, state, from, to, reason = nil|
      Omni::AgentStateLog.create!(
        account: workspace, user: user, state: state, started_at: from, ended_at: to,
        reason_name_snapshot: reason
      )
    end
    # Within: 45 Not Ready minutes exactly (<= 45), ready 435m, logout 17:00.
    log.call(within, 'ready', at.call(9), at.call(12))
    log.call(within, 'not_ready', at.call(12), at.call(12, 45), 'Break')
    log.call(within, 'ready', at.call(12, 45), at.call(17))
    log.call(within, 'offline', at.call(17), at.call(23))
    # Warning: 60 Not Ready minutes exactly (46-60), ready 420m.
    log.call(warning, 'ready', at.call(9), at.call(12))
    log.call(warning, 'not_ready', at.call(12), at.call(13), 'Lunch')
    log.call(warning, 'ready', at.call(13), at.call(17))
    log.call(warning, 'offline', at.call(17), at.call(23))
    # Exceeded: 30 + 31 = 61 Not Ready minutes (> 60), ready 419m, 2 breaks.
    log.call(exceeded, 'ready', at.call(9), at.call(12))
    log.call(exceeded, 'not_ready', at.call(12), at.call(12, 30), 'Lunch')
    log.call(exceeded, 'ready', at.call(12, 30), at.call(15))
    log.call(exceeded, 'not_ready', at.call(15), at.call(15, 31), 'Prayer')
    log.call(exceeded, 'ready', at.call(15, 31), at.call(17))
    log.call(exceeded, 'offline', at.call(17), at.call(23))

    window = { from: '2026-04-24', to: '2026-04-24' }
    get '/api/omni/v1/reports/agents-adherence', params: window.merge(tab: 'adherence_performance'), headers: admin_h
    expect(response).to have_http_status(:ok)
    ref = response.parsed_body['reference']
    expect(ref['thresholds']).to eq('warning_min' => 45, 'exceeded_min' => 60)
    expect(ref['kpis']).to eq('avg_ready_min' => 424.7, 'avg_not_ready_min' => 55.3, 'total_shifts' => 3)
    expect(ref['status_distribution'].map { |r| [r['status'], r['count'], r['pct']] })
      .to eq([['within_limit', 1, 33.3], ['warning', 1, 33.3], ['exceeded', 1, 33.3]])
    expect(ref['details'].map { |r| [r['name'], r['total_not_ready_min'], r['not_ready_adherence'], r['complete']] })
      .to eq([['Exceeded Agent', 61.0, 'exceeded', true],
              ['Warning Agent', 60.0, 'warning', true],
              ['Within Agent', 45.0, 'within_limit', true]])
    within_row = ref['details'].find { |r| r['name'] == 'Within Agent' }
    expect(within_row).to include('shift_date' => '2026-04-24', 'total_shift_hours' => 8.0,
                                  'not_ready_count' => 1, 'longest_not_ready_min' => 45.0)
    expect(within_row['shift_start']).to eq('2026-04-24T09:00:00Z')
    expect(within_row['shift_end']).to eq('2026-04-24T17:00:00Z')
    score = ref['score_card'].find { |r| r['name'] == 'Exceeded Agent' }
    expect(score).to include('pct_shifts_within_limit' => 0.0, 'pct_shifts_exceeded' => 100.0,
                             'avg_not_ready_min' => 61.0, 'avg_not_ready_count' => 2.0,
                             'longest_not_ready_min' => 31.0, 'total_logged_hours' => 8.0,
                             'shifts_worked' => 1, 'avg_shift_hours' => 8.0, 'pct_shifts_complete' => 100.0)
    expect(score['total_available_hours']).to eq(6.98)

    get '/api/omni/v1/reports/agents-adherence', params: window.merge(tab: 'not_ready_breakdown'), headers: admin_h
    breaks = response.parsed_body['reference']['breaks']
    expect(breaks.size).to eq(4)
    expect(breaks.select { |r| r['name'] == 'Exceeded Agent' }
                 .map { |r| [r['break_number'], r['break_duration_min'], r['break_reason']] })
      .to eq([[1, 30.0, 'Lunch'], [2, 31.0, 'Prayer']])

    # Agent Name filter scopes the reference model too.
    get '/api/omni/v1/reports/agents-adherence',
        params: window.merge(tab: 'adherence_performance', agent_id: within.id), headers: admin_h
    expect(response.parsed_body['reference']['details'].map { |r| r['name'] }).to eq(['Within Agent'])

    # Thresholds are admin-editable workspace settings; supervisor is refused,
    # and an inverted pair is rejected by the model validation.
    patch "/api/omni/v1/workspaces/#{workspace.id}/not-ready-thresholds",
          params: { not_ready_warning_min: 30, not_ready_exceeded_min: 50 }, headers: sup_h
    expect(response).to have_http_status(:forbidden)
    patch "/api/omni/v1/workspaces/#{workspace.id}/not-ready-thresholds",
          params: { not_ready_warning_min: 60, not_ready_exceeded_min: 60 }, headers: admin_h
    expect(response).to have_http_status(:unprocessable_entity)
    patch "/api/omni/v1/workspaces/#{workspace.id}/not-ready-thresholds",
          params: { not_ready_warning_min: 30, not_ready_exceeded_min: 50 }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body).to include('not_ready_warning_min' => 30, 'not_ready_exceeded_min' => 50)
    expect(Omni::AuditLog.where(action: 'workspace.not_ready_thresholds_updated')).to exist

    # With 30/50 the same shifts reclassify: 45 -> Warning, 60/61 -> Exceeded.
    get '/api/omni/v1/reports/agents-adherence', params: window.merge(tab: 'adherence_performance'), headers: admin_h
    ref = response.parsed_body['reference']
    expect(ref['thresholds']).to eq('warning_min' => 30, 'exceeded_min' => 50)
    expect(ref['status_distribution'].map { |r| [r['status'], r['count']] })
      .to eq([['within_limit', 0], ['warning', 1], ['exceeded', 2]])

    # An open shift (no logout yet) is incomplete with no shift end.
    log.call(within, 'ready', at.call(9, 0, 25), at.call(12, 0, 25))
    log.call(within, 'not_ready', at.call(12, 0, 25), at.call(12, 10, 25), 'Break')
    log.call(within, 'ready', at.call(12, 10, 25), nil)
    get '/api/omni/v1/reports/agents-adherence',
        params: { from: '2026-04-24', to: '2026-04-25', tab: 'adherence_performance', agent_id: within.id },
        headers: admin_h
    details = response.parsed_body['reference']['details']
    expect(details.size).to eq(2)
    expect(details.last).to include('shift_date' => '2026-04-25', 'complete' => false, 'shift_end' => nil)
    expect(response.parsed_body['reference']['score_card'].first['pct_shifts_complete']).to eq(50.0)
  end

  it 'unions conversation insights with sales orders on every Sales card (R7 B7)' do
    agent, = provision_user(role: 'agent', email: 'b7.ag@demo.local', sub: 'sub-b7-ag', name: 'B7 Agent')
    admin, admin_h = provision_user(role: 'admin', email: 'b7.adm@demo.local', sub: 'sub-b7-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Sales Desk', priority: 1, member_ids: [agent.id] }, actor: admin
    )
    cairo_tz = TZInfo::Timezone.get('Africa/Cairo')
    morning = Omni::Shift.safe_local_to_utc(cairo_tz, Date.new(2026, 4, 24), 9, 15)
    window = { from: '2026-04-24', to: '2026-04-24' }

    # Empty state: no insights, no orders -> zeroed KPIs, empty series, no error.
    get '/api/omni/v1/reports/sales-insights', params: window, headers: admin_h
    expect(response).to have_http_status(:ok)
    empty = response.parsed_body
    expect(empty['kpis']).to include('total_orders' => 0, 'total_conversations' => 0,
                                     'minimum_sales_value_cents' => nil, 'average_sales_value_cents' => nil)
    expect(empty['classification']).to eq([])
    expect(empty['root_causes']).to eq([])
    expect(empty['confirmed_sales_daily']).to eq([])
    expect(empty['by_queue']).to eq([])
    expect(empty['orders']).to eq([])

    sale_conv = create_conv(contact_name: 'B7 Sale', assignee: agent, team_id: wg.chatwoot_team_id, created_at: morning)
    abandoned_conv = create_conv(contact_name: 'B7 Abandoned', assignee: agent, team_id: wg.chatwoot_team_id,
                                 created_at: morning + 1.hour)
    order_conv = create_conv(contact_name: 'B7 Order', assignee: agent, team_id: wg.chatwoot_team_id,
                             created_at: morning + 2.hours)
    Omni::ConversationInsight.create!(
      account: workspace, conversation: sale_conv, classification: 'confirmed_sale',
      lead_score: 90, sales_value_cents: 20_000, currency: 'EGP', extracted_at: morning + 1.day
    )
    Omni::ConversationInsight.create!(
      account: workspace, conversation: abandoned_conv, classification: 'abandoned_order',
      root_cause: 'price', lead_score: 40, extracted_at: morning + 1.day
    )
    Omni::SalesOrder.create!(
      account: workspace, conversation: order_conv, inbox: inbox, agent: agent,
      external_order_id: 'B7-ORD', source_platform: 'shopify', status: 'paid', currency: 'EGP',
      amount_cents: 10_000, ordered_at: morning + 2.hours,
      metadata: { 'type' => 'confirmed_sale', 'lead_score' => '70' }
    )

    # Tenant isolation: another account's insight never leaks in, and the
    # model refuses a cross-account conversation.
    other_account = Account.create!(name: 'B7 Other')
    expect do
      Omni::ConversationInsight.create!(
        account: other_account, conversation: sale_conv, classification: 'confirmed_sale',
        extracted_at: morning
      )
    end.to raise_error(ActiveRecord::RecordInvalid)

    get '/api/omni/v1/reports/sales-insights', params: window, headers: admin_h
    body = response.parsed_body
    expect(body['kpis']).to include(
      'total_orders' => 3, 'order_rows' => 1, 'converted_orders' => 2,
      'gross_revenue_cents' => 30_000, 'minimum_sales_value_cents' => 10_000,
      'average_sales_value_cents' => 15_000, 'currency' => 'EGP', 'total_conversations' => 3
    )
    expect(body['classification'].map { |r| [r['label'], r['count']] })
      .to eq([['confirmed_sale', 2], ['abandoned_order', 1]])
    expect(body['root_causes']).to eq([{ 'label' => 'price', 'count' => 1 }])
    expect(body['confirmed_sales_daily']).to eq([{ 'date' => '2026-04-24', 'value' => 2 }])
    expect(body['sales_timeline']).to eq([{ 'date' => '2026-04-24', 'value' => 30_000 }])
    expect(body['average_daily_sales']).to eq([{ 'date' => '2026-04-24', 'value' => 15_000 }])
    expect(body['by_queue']).to eq([{ 'queue' => 'Sales Desk', 'count' => 3, 'value_cents' => 30_000 }])
    expect(body['orders'].map { |r| r['source'] }.sort).to eq(%w[insight insight order])
    expect(body['pagination']['total']).to eq(3)

    # Reference filters apply consistently to both sources.
    get '/api/omni/v1/reports/sales-insights', params: window.merge(type: 'abandoned_order'), headers: admin_h
    expect(response.parsed_body['kpis']['total_orders']).to eq(1)
    get '/api/omni/v1/reports/sales-insights', params: window.merge(root_cause: 'price'), headers: admin_h
    expect(response.parsed_body['orders'].map { |r| r['source'] }).to eq(['insight'])
    get '/api/omni/v1/reports/sales-insights', params: window.merge(lead_score: '70'), headers: admin_h
    expect(response.parsed_body['orders'].map { |r| r['source'] }).to eq(['order'])
    get '/api/omni/v1/reports/sales-insights', params: window.merge(lead_score: '90'), headers: admin_h
    expect(response.parsed_body['orders'].map { |r| r['source'] }).to eq(['insight'])
    get '/api/omni/v1/reports/sales-insights', params: window.merge(platform: 'Channel::WebWidget'), headers: admin_h
    expect(response.parsed_body['kpis']['total_orders']).to eq(3)
    get '/api/omni/v1/reports/sales-insights',
        params: { from: '2026-04-25', to: '2026-04-25' }, headers: admin_h
    expect(response.parsed_body['kpis']['total_orders']).to eq(0)

    # Catalog options union both sources too.
    get '/api/omni/v1/reports/catalog', headers: admin_h
    options = response.parsed_body['options']
    expect(options['sales_types']).to eq(%w[abandoned_order confirmed_sale])
    expect(options['sales_root_causes']).to eq(['price'])
    expect(options['sales_lead_scores']).to eq(%w[40 70 90])
  end

  it 'accepts comma-separated multi-select filters and a Day Hour range from the filter pills (R7 C1)' do
    agent, = provision_user(role: 'agent', email: 'c1.ag@demo.local', sub: 'sub-c1-ag', name: 'C1 Agent')
    other_agent, = provision_user(role: 'agent', email: 'c1.ag2@demo.local', sub: 'sub-c1-ag2', name: 'C1 Agent Two')
    _admin, admin_h = provision_user(role: 'admin', email: 'c1.adm@demo.local', sub: 'sub-c1-adm')
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Africa/Cairo')

    cairo_tz = TZInfo::Timezone.get('Africa/Cairo')
    morning = Omni::Shift.safe_local_to_utc(cairo_tz, Date.new(2026, 4, 24), 9, 15)
    create_conv(contact_name: 'C1 One', assignee: agent, created_at: morning)
    create_conv(contact_name: 'C1 Two', assignee: other_agent, created_at: morning + 3.hours)
    window = { from: '2026-04-24', to: '2026-04-24' }

    # Multi-select agents: both ids in one comma-separated value.
    get '/api/omni/v1/reports/historical-performance',
        params: window.merge(agent_id: "#{agent.id},#{other_agent.id}"), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(2)
    get '/api/omni/v1/reports/historical-performance',
        params: window.merge(agent_id: agent.id.to_s), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(1)

    # Multi-select platform list and Day Hour "between" range.
    get '/api/omni/v1/reports/historical-performance',
        params: window.merge(platform: 'Channel::WebWidget,Channel::Api'), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(2)
    get '/api/omni/v1/reports/historical-performance',
        params: window.merge(day_hour: '9-12'), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(2)
    get '/api/omni/v1/reports/historical-performance',
        params: window.merge(day_hour: '10-11'), headers: admin_h
    expect(response.parsed_body['kpis']['total_conversations']).to eq(0)
  end
end
