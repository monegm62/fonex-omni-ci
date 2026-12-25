# frozen_string_literal: true

require 'delegate'
require_relative '../../../../omni_spec_helper'

# Phase 11 P11.1: verifies cross-workspace role isolation, removal blocking
# Phases 7/8/9 endpoints and open ActionCable tabs, historical report retention
# of resolved conversations, Redis invalidation after commit (and not on
# rollback), and concurrent last-Admin races with two threads.
RSpec.describe 'Omni API v1 — P11.1 member access invalidation & guards', type: :request do
  let!(:workspace_a) { Account.create!(name: 'Acme P11 Workspace A') }
  let!(:workspace_b) { Account.create!(name: 'Acme P11 Workspace B') }
  let(:ai_secret) { 'p11-ai-secret-0123456789abcdef012345' }
  let(:flows_secret) { 'p11-flows-secret-0123456789abcdef012' }
  let(:issuer) { 'http://localhost:8088/auth/realms/fonex-omni' }

  around do |example|
    prev = ENV.to_h.slice('OMNI_DEFAULT_WORKSPACE_ID', 'OMNI_SERVICE_TOKEN_SECRET', 'OMNI_FLOWS_SERVICE_TOKEN_SECRET')
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace_a.id.to_s
    ENV['OMNI_SERVICE_TOKEN_SECRET'] = ai_secret
    ENV['OMNI_FLOWS_SERVICE_TOKEN_SECRET'] = flows_secret
    example.run
  ensure
    %w[OMNI_DEFAULT_WORKSPACE_ID OMNI_SERVICE_TOKEN_SECRET OMNI_FLOWS_SERVICE_TOKEN_SECRET].each do |key|
      ENV[key] = prev[key]
    end
  end

  def token_for(role, sub:, email:, name: 'P11 User')
    OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
  end

  def headers_for(token, workspace:)
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
  end

  def service_headers(account_id, issuer: 'omni-ai', secret: ai_secret)
    { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(issuer: issuer, audience: 'omni-core',
                                                            account_id: account_id, secret: secret)}" }
  end

  def provision!(role, sub:, email:, workspace: workspace_a, name: 'P11 User')
    hdrs = headers_for(token_for(role, sub: sub, email: email, name: name), workspace: workspace)
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  def capture_redis_publishes
    published = []
    allow(Redis::Alfred).to receive(:with).and_wrap_original do |orig, &block|
      orig.call do |conn|
        proxy = Class.new(SimpleDelegator) do
          define_method(:publish) do |channel, message|
            published << [channel, JSON.parse(message)]
            __getobj__.publish(channel, message)
          end
        end.new(conn)
        block.call(proxy)
      end
    end
    published
  end

  it 'keeps role in workspace A completely isolated from workspace B' do
    user, hdrs_a = provision!('admin', sub: 'sub-p11-dual', email: 'p11.dual@demo.local')
    Omni::WorkspaceMembership.create!(account: workspace_b, user: user, role: 'agent')
    AccountUser.create!(account: workspace_b, user: user, role: :agent)
    hdrs_b = headers_for(token_for('admin', sub: 'sub-p11-dual', email: 'p11.dual@demo.local'), workspace: workspace_b)

    get '/api/omni/v1/members', headers: hdrs_a
    expect(response).to have_http_status(:ok)

    get '/api/omni/v1/members', headers: hdrs_b
    expect(response).to have_http_status(:forbidden)

    get '/api/omni/v1/campaigns', headers: hdrs_b
    expect(response).to have_http_status(:forbidden)
  end

  it 'blocks removed members from Phases 7/8/9 endpoints and drops MonitorChannel immediately' do
    _, admin_h = provision!('admin', sub: 'sub-p11-adm1', email: 'p11.adm1@demo.local')
    sup, sup_h = provision!('supervisor', sub: 'sub-p11-sup1', email: 'p11.sup1@demo.local')
    sup_tok = token_for('supervisor', sub: 'sub-p11-sup1', email: 'p11.sup1@demo.local')

    cfg = Omni::ChannelProvisioner.new(account: workspace_a).create!(
      kind: 'webchat', attrs: { name: 'P11 Webchat', tag: 'p11_webchat_1' }
    )
    contact = Contact.create!(account: workspace_a, name: 'P11 Customer')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: SecureRandom.uuid)
    conv = Conversation.create!(account: workspace_a, inbox: cfg.inbox, contact: contact, contact_inbox: ci, assignee: sup)

    fake_conn = double('ActionCableConnection', identifiers: [], logger: Rails.logger, server: ActionCable.server,
                                                transmissions: [], transmit: nil)
    channel = Omni::MonitorChannel.new(fake_conn, 'mon', { token: sup_tok, account_id: workspace_a.id })
    callbacks = {}
    transmitted = []
    stopped = 0
    allow(channel).to receive(:stream_from) { |stream, &blk| callbacks[stream] = blk if blk }
    allow(channel).to receive(:stop_all_streams) { stopped += 1 }
    allow(channel).to receive(:transmit) { |data| transmitted << data }
    channel.subscribed
    user_stream = Omni::AccessInvalidation.monitor_user_stream(workspace_a.id, sup.id)
    expect(callbacks[user_stream]).to be_a(Proc)

    published = capture_redis_publishes
    allow(ActionCable.server).to receive(:broadcast).and_call_original

    get '/api/omni/v1/agent-states', headers: sup_h
    expect(response).to have_http_status(:ok)

    delete "/api/omni/v1/members/#{sup.id}", headers: admin_h
    expect(response).to have_http_status(:ok)

    # Redis invalidation published with exact channel & payload after commit.
    expect(published).to include(['omni:access:invalidate', hash_including(
      'account_id' => workspace_a.id, 'user_id' => sup.id, 'reason' => 'removed'
    )])
    expect(ActionCable.server).to have_received(:broadcast)
      .with(user_stream, hash_including(event: 'access.invalidated'))

    # Simulating ActionCable delivering the invalidation immediately revokes MonitorChannel.
    callbacks[user_stream].call
    expect(stopped).to eq(1)
    expect(channel.send(:subscription_rejected?)).to be(true)
    expect(transmitted).to eq([{ event: 'monitor.reauth_required', data: {} }])

    # Phase 7 workspace-access (omni-ai & omni-flows) and Agent Assist refuse the removed user.
    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-p11-sup1' },
                                                  headers: service_headers(workspace_a.id)
    expect(response).to have_http_status(:not_found)

    get '/api/omni/internal/v1/workspace-access', params: { iss: issuer, sub: 'sub-p11-sup1' },
                                                  headers: service_headers(workspace_a.id, issuer: 'omni-flows', secret: flows_secret)
    expect(response).to have_http_status(:not_found)

    get "/api/omni/internal/v1/assist/conversations/#{conv.id}", params: { user_id: sup.id },
                                                                 headers: service_headers(workspace_a.id)
    expect(response).to have_http_status(:not_found)

    # Phase 8 flow agent lookup excludes the removed user.
    get '/api/omni/internal/v1/flows/lookups/agents',
        params: { account_id: workspace_a.id },
        headers: service_headers(workspace_a.id, issuer: 'omni-flows', secret: flows_secret)
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['items'].map { |i| i['id'] }).not_to include(sup.id)

    # A Supervisor route they had a moment ago now rejects the removed user.
    get '/api/omni/v1/agent-states', headers: sup_h
    expect(response).to have_http_status(:forbidden)
  end

  it 'keeps assignee_id on resolved conversations for historical reports while unassigning open ones' do
    _, admin_h = provision!('admin', sub: 'sub-p11-hist-adm', email: 'p11.hist.adm@demo.local')
    agent, = provision!('agent', sub: 'sub-p11-hist-ag', email: 'p11.hist.ag@demo.local')
    cfg = Omni::ChannelProvisioner.new(account: workspace_a).create!(
      kind: 'email', attrs: { name: 'P11 Mail', tag: 'p11_mail_hist', email: 'p11.desk@demo.local' }
    )
    contact = Contact.create!(account: workspace_a, name: 'Hist Customer', email: 'hist.cust@demo.local')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: 'hist.cust@demo.local')
    open_conv = Conversation.create!(account: workspace_a, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                     assignee: agent, status: :open)
    resolved_conv = Conversation.create!(account: workspace_a, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                         assignee: agent, status: :resolved)

    delete "/api/omni/v1/members/#{agent.id}", headers: admin_h
    expect(response).to have_http_status(:ok)

    expect(open_conv.reload.assignee_id).to be_nil
    expect(resolved_conv.reload.assignee_id).to eq(agent.id)
  end

  it 'publishes Redis invalidation on role change and reactivation, never on rollback or no-op' do
    _, admin_h = provision!('admin', sub: 'sub-p11-pub-adm', email: 'p11.pub.adm@demo.local')
    agent, = provision!('agent', sub: 'sub-p11-pub-ag', email: 'p11.pub.ag@demo.local')
    published = capture_redis_publishes

    # No-op role change publishes nothing.
    patch "/api/omni/v1/members/#{agent.id}", params: { role: 'agent' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(published).to be_empty

    # Rolled-back change publishes nothing.
    allow(Omni::AuditLog).to receive(:record!).and_raise(ActiveRecord::Rollback)
    patch "/api/omni/v1/members/#{agent.id}", params: { role: 'supervisor' }, headers: admin_h, as: :json
    expect(published).to be_empty
    expect(Omni::WorkspaceMembership.find_by!(account_id: workspace_a.id, user_id: agent.id).role).to eq('agent')
    allow(Omni::AuditLog).to receive(:record!).and_call_original

    # Real role change publishes once.
    patch "/api/omni/v1/members/#{agent.id}", params: { role: 'supervisor' }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(published).to contain_exactly(['omni:access:invalidate', hash_including(
      'account_id' => workspace_a.id, 'user_id' => agent.id, 'reason' => 'role_changed'
    )])

    # Removal + reactivation publish removed and reactivated.
    published.clear
    delete "/api/omni/v1/members/#{agent.id}", headers: admin_h
    expect(response).to have_http_status(:ok)
    post '/api/omni/v1/members', params: { name: 'P11 User', email: 'p11.pub.ag@demo.local', role: 'agent' },
                                 headers: admin_h, as: :json
    expect(response).to have_http_status(:created)
    expect(published.map { |_, body| body['reason'] }).to eq(%w[removed reactivated])
  end
end

# Kept in its own top-level group so `use_transactional_tests = false` never
# leaks outer request-spec fixtures into subsequent specs.
RSpec.describe 'Omni::MemberActions — concurrent last-Admin races (non-transactional)' do
  self.use_transactional_tests = false

  let!(:race_ws) { Account.create!(name: 'Acme P11 Race') }
  let!(:admin_one) do
    User.create!(email: 'p11.race1@demo.local', name: 'Race One', password: 'Password1!demo', confirmed_at: Time.current)
  end
  let!(:admin_two) do
    User.create!(email: 'p11.race2@demo.local', name: 'Race Two', password: 'Password1!demo', confirmed_at: Time.current)
  end
  let!(:m_one) { Omni::WorkspaceMembership.create!(account: race_ws, user: admin_one, role: 'admin') }
  let!(:m_two) { Omni::WorkspaceMembership.create!(account: race_ws, user: admin_two, role: 'admin') }

  before do
    AccountUser.create!(account: race_ws, user: admin_one, role: :administrator)
    AccountUser.create!(account: race_ws, user: admin_two, role: :administrator)
  end

  after do
    ActiveRecord::Base.connection_pool.with_connection do
      # omni.audit_logs is append-only (Phase 11 B4 trigger); leave audit rows intact.
      Omni::AgentStateLog.where(account_id: race_ws.id).delete_all
      Omni::AgentState.where(account_id: race_ws.id).delete_all
      Omni::WorkspaceMembership.where(account_id: race_ws.id).delete_all
      AccountUser.where(account_id: race_ws.id).delete_all
      NotificationSetting.where(account_id: race_ws.id).delete_all
      race_ws.destroy!
      admin_one.destroy!
      admin_two.destroy!
    end
  end

  it 'leaves at least one active Admin when two Admins remove each other at the exact same moment' do
    barrier = Concurrent::CyclicBarrier.new(2)
    results = Concurrent::Array.new
    errors = Concurrent::Array.new
    pairs = [[admin_one.id, m_two.id], [admin_two.id, m_one.id]]

    threads = pairs.map do |actor_id, target_id|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          acct = Account.find(race_ws.id)
          actor = User.find(actor_id)
          target = Omni::WorkspaceMembership.find(target_id)
          barrier.wait
          results << Omni::MemberActions.new(account: acct, actor: actor).remove_member!(target)
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)

    expect(errors).to be_empty
    expect(results).to include(:ok)
    expect(results.count(:ok)).to eq(1)
    expect(Omni::WorkspaceMembership.active.where(account_id: race_ws.id, role: 'admin').count).to eq(1)
  end

  it 'leaves at least one active Admin when two Admins demote each other at the exact same moment' do
    barrier = Concurrent::CyclicBarrier.new(2)
    results = Concurrent::Array.new
    errors = Concurrent::Array.new
    pairs = [[admin_one.id, m_two.id], [admin_two.id, m_one.id]]

    threads = pairs.map do |actor_id, target_id|
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          acct = Account.find(race_ws.id)
          actor = User.find(actor_id)
          target = Omni::WorkspaceMembership.find(target_id)
          barrier.wait
          results << Omni::MemberActions.new(account: acct, actor: actor).change_role!(target, 'agent')
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)

    expect(errors).to be_empty
    expect(results.count(:ok)).to eq(1)
    expect(Omni::WorkspaceMembership.active.where(account_id: race_ws.id, role: 'admin').count).to eq(1)
  end
end
