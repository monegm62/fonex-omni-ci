# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — SLA policies: switch, inbox, monitor, report and limits', type: :request do
  include ActiveSupport::Testing::TimeHelpers

  let!(:workspace) { Account.create!(name: 'Acme SLA API') }
  let!(:channel) { Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'SLA', tag: 'sla_api' }) }
  let(:monday) { Time.utc(2027, 1, 4, 10, 0, 0) }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    travel_to(monday) { example.run }
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision(role, name)
    token = OmniJwtTestHelper.build_token('sub' => "sub-sla-#{name}", 'email' => "sla.#{name}@demo.local", 'name' => name,
                                          'omni_roles' => ["omni_#{role}"], 'iat' => Time.now.to_i, 'exp' => Time.now.to_i + 86_400)
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    user = User.find_by!(email: "sla.#{name}@demo.local")
    InboxMember.find_or_create_by!(inbox: channel.inbox, user: user)
    [user, headers]
  end

  def enable
    Omni::WorkspaceSetting.find_or_create_by!(account_id: workspace.id).update!(sla_enabled: true)
  end

  def waiting_conversation(name, assignee: nil, team: nil)
    contact = Contact.create!(account: workspace, name: name)
    link = ContactInbox.create!(contact: contact, inbox: channel.inbox, source_id: SecureRandom.hex(8))
    conv = Conversation.create!(account: workspace, inbox: channel.inbox, contact: contact, contact_inbox: link,
                                assignee: assignee, team: team)
    conv.messages.create!(account: workspace, inbox: channel.inbox, sender: contact, message_type: :incoming, content: 'Hi')
    conv
  end

  def policy(**attrs)
    Omni::SlaPolicy.create!({ account: workspace, name: 'Standard', first_response_min: 30 }.merge(attrs))
  end

  def sla_queries(&)
    queries = []
    subscriber = ->(*, payload) { queries << payload[:sql] if payload[:sql].include?('omni"."sla_') }
    ActiveSupport::Notifications.subscribed(subscriber, 'sql.active_record', &)
    queries
  end

  it 'lets only an Admin turn the switch on, audited, and manage policies' do
    _, admin_h = provision('admin', 'adm')
    _, sup_h = provision('supervisor', 'sup')

    put '/api/omni/v1/sla/settings', params: { enabled: true }, headers: sup_h, as: :json
    expect(response).to have_http_status(:forbidden)
    get '/api/omni/v1/sla', headers: admin_h
    expect(response.parsed_body).to include('enabled' => false, 'policies' => [])

    put '/api/omni/v1/sla/settings', params: { enabled: true }, headers: admin_h, as: :json
    expect(response.parsed_body['enabled']).to be(true)
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.sla_updated').count).to eq(1)

    post '/api/omni/v1/sla/policies', params: { name: 'No target' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:unprocessable_entity)
    post '/api/omni/v1/sla/policies', params: { name: 'A', first_response_min: 5, priorities: ['urgent'] }, headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    first = response.parsed_body.dig('policy', 'id')
    post '/api/omni/v1/sla/policies', params: { name: 'B', resolution_min: 60 }, headers: admin_h, as: :json
    second = response.parsed_body.dig('policy', 'id')

    put '/api/omni/v1/sla/order', params: { ids: [second, first] }, headers: admin_h, as: :json
    expect(response.parsed_body['policies'].map { |p| p['id'] }).to eq([second, first])
  end

  it 'never reads or changes another workspace policy' do
    _, admin_h = provision('admin', 'adm2')
    other = Omni::SlaPolicy.create!(account: Account.create!(name: 'Other'), name: 'Theirs', first_response_min: 5)

    get '/api/omni/v1/sla', headers: admin_h
    expect(response.parsed_body['policies']).to eq([])
    patch "/api/omni/v1/sla/policies/#{other.id}", params: { name: 'Mine' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:not_found)
    delete "/api/omni/v1/sla/policies/#{other.id}", headers: admin_h
    expect(response).to have_http_status(:not_found)
  end

  it 'does not touch the SLA tables for the inbox list while Off' do
    _, sup_h = provision('supervisor', 'sup3')
    policy
    waiting_conversation('Off')

    queries = sla_queries do
      get '/api/omni/v1/inbox/conversations', params: { scope: 'all', sort: 'sla_due', sla: 'late' }, headers: sup_h
    end

    expect(response).to have_http_status(:ok)
    expect(queries).to eq([])
    expect(response.parsed_body['conversations'].size).to eq(1)
    expect(response.parsed_body['conversations'].first).not_to have_key('sla')
    expect(response.parsed_body['meta']).not_to have_key('sla_enabled')
  end

  it 'shows, filters and sorts by the due time, and counts late conversations on the Monitor' do
    _, sup_h = provision('supervisor', 'sup4')
    enable
    policy(first_response_min: 60)
    older = waiting_conversation('Older')
    travel 30.minutes
    Omni::SlaPolicy.update_all(first_response_min: 5)
    newer = waiting_conversation('Newer')
    travel 10.minutes

    get '/api/omni/v1/inbox/conversations', params: { scope: 'all', sort: 'sla_due' }, headers: sup_h
    body = response.parsed_body
    expect(body['conversations'].map { |c| c['id'] }).to eq([newer.id, older.id])
    expect(body['conversations'].first['sla']).to include('policy' => 'Standard', 'kind' => 'first_response', 'paused' => false,
                                                          'due_at' => (monday + 35.minutes).iso8601)
    expect(body.dig('meta', 'sla_enabled')).to be(true)

    get '/api/omni/v1/inbox/conversations', params: { scope: 'all', sla: 'late' }, headers: sup_h
    expect(response.parsed_body['conversations'].map { |c| c['id'] }).to eq([newer.id])
    get '/api/omni/v1/inbox/conversations', params: { scope: 'all', sla: 'due_soon' }, headers: sup_h
    expect(response.parsed_body['conversations']).to eq([])

    get '/api/omni/v1/monitor/overview', headers: sup_h
    expect(response.parsed_body.dig('overview', 'late')).to eq(1)
    expect(response.parsed_body.dig('overview', 'all')).to eq(2)
  end

  it 'reports targets met and breached, exports them, and keeps a supervisor to their workgroups' do
    agent, = provision('agent', 'ag5')
    sup, sup_h = provision('supervisor', 'sup5')
    _, admin_h = provision('admin', 'adm5')
    enable
    mine, theirs = %w[Mine Theirs].map do |name|
      team = Team.create!(account: workspace, name: name.downcase)
      TeamMember.create!(team: team, user: agent) # or Chatwoot drops the assignee
      Omni::Workgroup.create!(account: workspace, name: name, chatwoot_team: team)
    end
    Omni::WorkgroupMember.create!(workgroup: mine, user: sup)
    policy
    answered, late = [mine, theirs].map { |wg| waiting_conversation(wg.name, assignee: agent, team: wg.chatwoot_team) }
    travel 10.minutes
    answered.messages.create!(account: workspace, inbox: channel.inbox, sender: agent, message_type: :outgoing, content: 'Yes')
    travel 40.minutes
    Omni::Sla::Sweep.run

    get '/api/omni/v1/reports/sla', headers: admin_h
    body = response.parsed_body
    expect(body['kpis']).to eq('met' => 1, 'missed' => 1, 'hit_rate' => 50.0, 'breached_conversations' => 1)
    expect(body['policies']).to contain_exactly(include('name' => 'Standard', 'met' => 1, 'missed' => 1))
    expect(body['workgroups'].map { |r| r.values_at('name', 'met', 'missed') }).to eq([['Mine', 1, 0], ['Theirs', 0, 1]])
    expect(body['agents']).to contain_exactly(include('name' => agent.name, 'met' => 1, 'missed' => 1))
    expect(late.reload.assignee_id).to eq(agent.id)

    get '/api/omni/v1/reports/sla/export', headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.body).to include('Workgroup,Theirs,0,1,0.0')

    Omni::WorkspaceSetting.find_by(account_id: workspace.id).update!(filter_by_assigned_workgroup: true)
    get '/api/omni/v1/reports/sla', headers: sup_h
    expect(response.parsed_body['workgroups'].map { |r| r['name'] }).to eq(['Mine'])
    expect(response.parsed_body['kpis']).to include('met' => 1, 'missed' => 0)
    get '/api/omni/v1/monitor/overview', headers: sup_h
    expect(response.parsed_body.dig('overview', 'late')).to eq(0)
  end
end
