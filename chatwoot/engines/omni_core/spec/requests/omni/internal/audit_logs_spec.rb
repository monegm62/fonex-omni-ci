# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# omni-flows (Phase 8, design item 36) and omni-ai write their changes to the admin audit log.
RSpec.describe 'Omni internal API — audit logs', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Audit') }
  let!(:other_workspace) { Account.create!(name: 'Other Audit') }
  let!(:member) { create_member(workspace, 'audit.admin@demo.local') }
  let!(:outsider) { create_member(other_workspace, 'audit.outsider@demo.local') }
  let(:secret) { 'internal-spec-secret-0123456789abcdef' }
  let(:flows_secret) { 'internal-flows-spec-secret-0123456789ab' }

  around do |example|
    prev_secret = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', nil)
    prev_flows_secret = ENV.fetch('OMNI_FLOWS_SERVICE_TOKEN_SECRET', nil)
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = secret
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = flows_secret
    example.run
  ensure
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = prev_secret
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = prev_flows_secret
  end

  def create_member(account, email)
    user = User.create!(name: 'Audit User', email: email, password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    Omni::WorkspaceMembership.create!(user_id: user.id, account_id: account.id, role: 'admin')
    user
  end

  def headers(account_id, issuer: 'omni-flows', key: flows_secret)
    token = Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core', account_id: account_id, secret: key)
    { 'Authorization' => "Bearer #{token}" }
  end

  def entry(overrides = {})
    { account_id: workspace.id, actor_user_id: member.id, action: 'flows.flow.created',
      target_type: 'flows.flow', target_id: '7', metadata: { name: 'Welcome', count: 2 } }.merge(overrides)
  end

  def record(body, auth = headers(workspace.id))
    post '/api/omni/internal/v1/audit-logs', params: body, headers: auth, as: :json
  end

  it 'records the change for the workspace of the token' do
    expect { record(entry) }.to change(Omni::AuditLog, :count).by(1)
    expect(response).to have_http_status(:created)
    expect(Omni::AuditLog.last).to have_attributes(
      account_id: workspace.id, actor_user_id: member.id, action: 'flows.flow.created',
      target_type: 'flows.flow', target_id: '7', metadata: { 'name' => 'Welcome', 'count' => 2 },
      ip_address: nil, user_agent: nil
    )
  end

  it 'records a publish and a restore' do
    %w[flows.flow.published flows.flow.version_restored flows.function.tested].each do |action|
      expect { record(entry(action: action, metadata: { number: 3 })) }.to change(Omni::AuditLog, :count).by(1)
      expect(Omni::AuditLog.last.action).to eq(action)
    end
  end

  def ai_entry(overrides = {})
    entry({ action: 'ai.agent.updated', target_type: 'ai.agent',
            metadata: { name: 'Sales', fields: 'soul, tools' } }.merge(overrides))
  end

  def ai_headers
    headers(workspace.id, issuer: 'omni-ai', key: secret)
  end

  it "records omni-ai's AI settings changes" do
    expect { record(ai_entry, ai_headers) }.to change(Omni::AuditLog, :count).by(1)
    expect(Omni::AuditLog.last).to have_attributes(action: 'ai.agent.updated', target_type: 'ai.agent',
                                                   metadata: { 'name' => 'Sales', 'fields' => 'soul, tools' })
  end

  it 'puts a spent AI limit in the bell of its own workspace, and names no person' do
    notice = { action: 'ai.cost_limit.reached', target_type: 'ai.cost_limit', target_id: nil, metadata: {} }
    record(entry(notice.merge(actor_user_id: member.id)), ai_headers)
    expect(response).to have_http_status(:unprocessable_entity)
    record(ai_entry(actor_user_id: nil), ai_headers)
    expect(response).to have_http_status(:unprocessable_entity)

    record(entry(notice.merge(actor_user_id: nil)), ai_headers)
    expect(response).to have_http_status(:created)
    expect(Omni::AuditLog.alerts.pluck(:account_id, :action)).to eq([[workspace.id, 'ai.cost_limit.reached']])
  end

  it 'keeps each service to its own actions, and omni-ai to the listed metadata' do
    expect do
      record(entry, ai_headers)
      record(ai_entry)
      record(ai_entry(action: 'ai.agent.anything'), ai_headers)
      record(ai_entry(target_type: 'flows.flow'), ai_headers)
      record(ai_entry(metadata: { name: 'Sales', soul: 'the prompt' }), ai_headers)
    end.not_to change(Omni::AuditLog, :count)
    expect(response).to have_http_status(:unprocessable_entity)
  end

  it 'refuses a token not signed with its own service key' do
    record(ai_entry, headers(workspace.id, issuer: 'omni-ai', key: flows_secret))
    expect(response).to have_http_status(:unauthorized)
    record(entry, headers(workspace.id, key: secret))
    expect(response).to have_http_status(:unauthorized)
    record(entry, {})
    expect(response).to have_http_status(:unauthorized)
  end

  it 'refuses another workspace, a missing one and an actor outside it' do
    expect do
      record(entry(account_id: other_workspace.id, actor_user_id: outsider.id))
      expect(response).to have_http_status(:unprocessable_entity)
      record(entry(actor_user_id: outsider.id))
      expect(response).to have_http_status(:unprocessable_entity)
      record(entry(account_id: 999_999_999), headers(999_999_999))
      expect(response).to have_http_status(:unprocessable_entity)
      record(entry(actor_user_id: nil))
      expect(response).to have_http_status(:unprocessable_entity)
    end.not_to change(Omni::AuditLog, :count)
  end

  it 'refuses an action outside the studio list and a bad target' do
    expect do
      ['channel.deleted', 'flows.flow.anything', '', nil].each do |action|
        record(entry(action: action))
        expect(response).to have_http_status(:unprocessable_entity)
      end
      record(entry(target_type: 'User'))
      expect(response).to have_http_status(:unprocessable_entity)
      record(entry(target_id: 'x' * 65))
      expect(response).to have_http_status(:unprocessable_entity)
    end.not_to change(Omni::AuditLog, :count)
  end

  it 'refuses metadata that is not a small flat object' do
    expect do
      [
        { nested: { a: 1 } },
        { list: [1] },
        (1..11).to_h { |i| ["k#{i}", i] },
        { name: 'x' * 201 },
        (1..6).to_h { |i| ["k#{i}", 'ش' * 200] },
        { name: "a\u0000b" },
        'text'
      ].each do |metadata|
        record(entry(metadata: metadata))
        expect(response).to have_http_status(:unprocessable_entity), metadata.inspect[0, 60]
      end
    end.not_to change(Omni::AuditLog, :count)
  end
end
