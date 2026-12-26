# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Omni API v1 — Realtime Monitor [01][02][37], Coalescing, Attribution & Carry-Overs',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Monitor Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision_user(role:, email:, sub:, name: nil)
    token = OmniJwtTestHelper.build_token(
      'sub' => sub, 'email' => email, 'name' => name || "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    headers = { 'Authorization' => "Bearer #{token}" }
    get '/api/omni/v1/me', headers: headers
    [User.find_by!(email: email), headers, token]
  end

  let!(:web_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat', attrs: { name: 'Acme Web Monitor', tag: 'acme_mon_web' }
    )
  end

  let!(:email_channel) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'email', attrs: { name: 'Acme Mail Monitor', tag: 'acme_mon_mail', email: 'mon@acme.demo.local' }
    )
  end

  def make_conv(inbox:, contact_name:, status: :open, assignee: nil, team: nil, **opts)
    contact = Contact.create!(account: workspace, name: contact_name, email: "#{SecureRandom.hex(4)}@example.test")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(8))
    conv = Conversation.create!(
      account: workspace, inbox: inbox, contact: contact, contact_inbox: ci,
      status: status, assignee: assignee, team: team, assignee_agent_bot_id: opts[:bot_id]
    )
    created = opts.fetch(:created_at, Time.current)
    conv.update_columns(
      created_at: created, status_changed_at: opts.fetch(:status_changed_at, Time.current),
      waiting_since: opts[:waiting_since], last_activity_at: created
    )
    conv.reload
  end

  it 'matches direct SQL across all 6 buckets, attributes workgroups (🟠 3), and tracks Pending/Handle Time on transfer (🟠 2)' do
    admin, admin_h, = provision_user(role: 'admin', email: 'mon.adm@demo.local', sub: 'sub-mon-adm', name: 'Admin Mon')
    agent_a, a_h, = provision_user(role: 'agent', email: 'mon.a@demo.local', sub: 'sub-mon-a', name: 'Agent Alpha')
    agent_b, b_h, = provision_user(role: 'agent', email: 'mon.b@demo.local', sub: 'sub-mon-b', name: 'Agent Beta')

    wg1 = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Alpha Support', priority: 1, handover_timeout_sec: 120,
               member_ids: [agent_a.id, agent_b.id], inbox_ids: [web_channel.inbox_id] },
      actor: admin
    )
    wg2 = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Beta Mail', priority: 2, member_ids: [agent_a.id, agent_b.id] }, actor: admin
    )
    InboxMember.find_or_create_by!(inbox: email_channel.inbox, user: agent_a)
    InboxMember.find_or_create_by!(inbox: email_channel.inbox, user: agent_b)
    Omni::AgentStateService.new(account: workspace).transition!(user: agent_a, state: 'ready')
    Omni::AgentStateService.new(account: workspace).transition!(user: agent_b, state: 'ready')

    # 1. With Operator (bot pending) in wg1 (team_id)
    make_conv(inbox: web_channel.inbox, contact_name: 'Bot Visitor', status: :pending, team: wg1.chatwoot_team)
    # 2. Queued in wg1 via active QueueEntry (🟠 3 case 1: active queue_entry.workgroup_id)
    c_queued = make_conv(inbox: email_channel.inbox, contact_name: 'Queued Visitor',
                         status: :open, waiting_since: 5.minutes.ago)
    Omni::QueueEntry.create!(account: workspace, conversation: c_queued, workgroup: wg1,
                             status: 'queued', priority: 1, enqueued_at: 5.minutes.ago)
    # 3. Pending in wg1 (open + assigned + active queue_entry with handover_deadline_at)
    c_pend = make_conv(inbox: email_channel.inbox, contact_name: 'Pending Visitor',
                       status: :open, assignee: agent_a, team: wg1.chatwoot_team, waiting_since: 2.minutes.ago)
    Omni::QueueEntry.create!(account: workspace, conversation: c_pend, workgroup: wg1,
                             status: 'assigned', priority: 1, assigned_user: agent_a,
                             enqueued_at: 3.minutes.ago, assigned_at: 2.minutes.ago,
                             handover_deadline_at: 2.minutes.from_now)
    # 4. Active in wg2 via team_id with NO queue entry (🟠 3 case 2 + manual join Active rule 🟠 2)
    c_active = make_conv(inbox: email_channel.inbox, contact_name: 'Active Visitor',
                         status: :open, assignee: agent_a, team: wg2.chatwoot_team,
                         created_at: 2.hours.ago)
    # 5. Snoozed with NO workgroup (🟠 3 case 3: counted in Overview, omitted from workgroup rows)
    make_conv(inbox: email_channel.inbox, contact_name: 'Manual Snoozed', status: :snoozed)
    # 6. Resolved today in wg2 + old resolved 3 days ago (excluded from today)
    make_conv(inbox: email_channel.inbox, contact_name: 'Resolved Today',
              status: :resolved, team: wg2.chatwoot_team, status_changed_at: Time.current)
    make_conv(inbox: email_channel.inbox, contact_name: 'Old Resolved',
              status: :resolved, team: wg2.chatwoot_team, created_at: 4.days.ago, status_changed_at: 3.days.ago)

    # Clear cache to assert fresh DB aggregation
    Omni::MonitorSnapshotPublisher.notify!(account_id: workspace.id, reason: 'test_seed')

    get '/api/omni/v1/monitor/overview', headers: admin_h
    expect(response).to have_http_status(:ok)
    ov = response.parsed_body['overview']
    expect(ov).to eq(
      'all' => 6, 'with_operator' => 1, 'queued' => 1, 'pending' => 1,
      'active' => 1, 'snoozed' => 1, 'resolved' => 1
    )
    expect(response.parsed_body.dig('meta', 'computed_at')).to be_present

    # Workgroups attribution (🟠 3): wg1 has bot+queued+pending, wg2 has active+resolved_today, manual snoozed in neither
    get '/api/omni/v1/monitor/workgroups', headers: admin_h
    expect(response).to have_http_status(:ok)
    wg_rows = response.parsed_body['workgroups'].index_by { |w| w['id'] }
    expect(wg_rows[wg1.id]).to include('with_operator' => 1, 'queued' => 1, 'pending' => 1, 'active' => 0, 'ready_members' => 2)
    expect(wg_rows[wg2.id]).to include('active' => 1, 'resolved' => 1, 'snoozed' => 0)
    expect(wg_rows.values.sum { |w| w['snoozed'] }).to eq(0) # manual snoozed has no workgroup

    # Transfer Active conversation c_active (created 2h ago) from agent_a to agent_b (🟠 2)
    post "/api/omni/v1/inbox/conversations/#{c_active.id}/transfer",
         params: { target_type: 'agent', target_id: agent_b.id }, headers: a_h, as: :json
    expect(response).to have_http_status(:ok)

    # Immediately shows as Pending for agent_b with handle time ~= 0 (NOT 2 hours!)
    get '/api/omni/v1/monitor/members', headers: admin_h
    expect(response).to have_http_status(:ok)
    row_b = response.parsed_body['members'].find { |m| m['user_id'] == agent_b.id }
    expect(row_b['pending']).to eq(1)
    expect(row_b['active']).to eq(0)
    expect(row_b['longest_handle_sec']).to be < 15

    get '/api/omni/v1/monitor/interactions', params: { assignee_id: agent_b.id, status: 'pending' }, headers: admin_h
    expect(response).to have_http_status(:ok)
    expect(response.parsed_body['interactions'].map { |i| i['id'] }).to eq([c_active.id])

    # Agent B replies -> flips immediately to Active (🟠 2)
    post "/api/omni/v1/inbox/conversations/#{c_active.id}/messages",
         params: { mode: 'message', content: 'Hi, taking over now!' }, headers: b_h, as: :json
    expect(response).to have_http_status(:created)

    get '/api/omni/v1/monitor/members', headers: admin_h
    row_b_after = response.parsed_body['members'].find { |m| m['user_id'] == agent_b.id }
    expect(row_b_after['pending']).to eq(0)
    expect(row_b_after['active']).to eq(1)
  end

  it 'enforces RBAC, workgroup visibility, supervisor Resolve/Transfer (🟡 8), immediate set-offline push (🟠 5), and single drain' do
    admin, admin_h, = provision_user(role: 'admin', email: 'mon.rbac.adm@demo.local', sub: 'sub-mr-adm')
    sup_r, sup_r_h, = provision_user(role: 'supervisor', email: 'mon.rbac.sup@demo.local', sub: 'sub-mr-sup', name: 'Sup Rana')
    agent1, a1_h, = provision_user(role: 'agent', email: 'mon.rbac.a1@demo.local', sub: 'sub-mr-a1', name: 'Agent One')
    agent2, = provision_user(role: 'agent', email: 'mon.rbac.a2@demo.local', sub: 'sub-mr-a2', name: 'Agent Two')

    wg_vis = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Visible WG', priority: 1, max_concurrent_conversations: 1,
               member_ids: [sup_r.id, agent1.id], inbox_ids: [web_channel.inbox_id] },
      actor: admin
    )
    wg_hid = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Hidden WG', priority: 2, member_ids: [agent2.id], inbox_ids: [email_channel.inbox_id] },
      actor: admin
    )
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    Omni::AgentStateService.new(account: workspace).transition!(user: agent1, state: 'ready')
    Omni::AgentStateService.new(account: workspace).transition!(user: agent2, state: 'ready')

    # Agent denied on all monitor endpoints (403)
    %w[overview workgroups members interactions].each do |ep|
      get "/api/omni/v1/monitor/#{ep}", headers: a1_h
      expect(response).to have_http_status(:forbidden)
    end

    # Route c_vis through wg_vis (assigns agent1 + creates active QueueEntry) so resolve drains once
    c_vis = make_conv(inbox: web_channel.inbox, contact_name: 'Vis Cust', status: :open)
    expect(c_vis.reload.assignee_id).to eq(agent1.id)
    c_hid = make_conv(inbox: email_channel.inbox, contact_name: 'Hid Cust', status: :open,
                      assignee: agent2, team: wg_hid.chatwoot_team)

    # Restricted supervisor sees only wg_vis and gets 403 on hidden resolve / transfer / set-offline (🟡 8)
    get '/api/omni/v1/monitor/workgroups', headers: sup_r_h
    expect(response.parsed_body['workgroups'].map { |w| w['id'] }).to eq([wg_vis.id])

    post "/api/omni/v1/monitor/interactions/#{c_hid.id}/resolve", headers: sup_r_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/monitor/interactions/#{c_hid.id}/transfer",
         params: { target_type: 'workgroup', target_id: wg_vis.id }, headers: sup_r_h, as: :json
    expect(response).to have_http_status(:forbidden)

    post "/api/omni/v1/agent-states/#{agent2.id}/set-offline", headers: sup_r_h, as: :json
    expect(response).to have_http_status(:forbidden)

    # Supervisor resolve on visible conversation records "Resolved by supervisor <name>" and drains ONCE (Phase 3 note + 🟡 8)
    drain_calls = 0
    allow_any_instance_of(Omni::RoutingEngine).to receive(:drain_for_agent!).and_wrap_original do |orig, *args|
      drain_calls += 1
      orig.call(*args)
    end
    post "/api/omni/v1/monitor/interactions/#{c_vis.id}/resolve", headers: sup_r_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(c_vis.reload).to be_resolved
    # The drain runs in Omni::QueueDrainJob, not inside the request (old-phases review 5)
    expect(drain_calls).to eq(0)
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(drain_calls).to eq(1)
    ev = Omni::ConversationEvent.where(conversation_id: c_vis.id, event_type: 'resolved').last
    expect(ev.summary).to eq('Resolved by supervisor Sup Rana')
    expect(Omni::AuditLog.where(action: 'monitor.interaction_resolved', target_id: c_vis.id)).to exist

    # Supervisor set-offline broadcasts immediately to agent's RoomChannel pubsub_token and stops routing (🟠 5)
    user_pushes = []
    allow(ActionCable.server).to receive(:broadcast) do |stream, data|
      user_pushes << [stream, data] if stream == agent1.pubsub_token
    end
    post "/api/omni/v1/agent-states/#{agent1.id}/set-offline", headers: sup_r_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(user_pushes).not_to be_empty
    expect(user_pushes.last[1][:event]).to eq('omni.agent_state.changed')
    expect(user_pushes.last[1][:data][:state]).to eq('offline')

    # New conversation on web_channel must NOT be assigned to agent1 (now offline)
    c_after = make_conv(inbox: web_channel.inbox, contact_name: 'After Offline', status: :open)
    expect(c_after.reload.assignee_id).to be_nil

    # Supervisor transfer to workgroup works and audits
    post "/api/omni/v1/monitor/interactions/#{c_hid.id}/transfer",
         params: { target_type: 'workgroup', target_id: wg_vis.id }, headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(Omni::AuditLog.where(action: 'monitor.interaction_transferred', target_id: c_hid.id)).to exist
  end

  it 'enforces MonitorChannel supervisor RBAC, stream isolation, and 60s JWT/role revalidation (🟡 7)' do
    _, _, agent_tok = provision_user(role: 'agent', email: 'ch.a@demo.local', sub: 'sub-ch-a')
    sup, _, sup_tok = provision_user(role: 'supervisor', email: 'ch.s@demo.local', sub: 'sub-ch-s')

    fake_conn = double(
      'ActionCableConnection',
      identifiers: [], logger: Rails.logger, server: ActionCable.server, transmissions: [], transmit: nil
    )

    # Agent rejected on subscribe
    agent_ch = Omni::MonitorChannel.new(fake_conn, 'mon', { token: agent_tok, account_id: workspace.id })
    allow(agent_ch).to receive(:stream_from)
    agent_ch.subscribed
    expect(agent_ch.send(:subscription_rejected?)).to be(true)

    # Unrestricted supervisor streams :full
    sup_ch = Omni::MonitorChannel.new(fake_conn, 'mon', { token: sup_tok, account_id: workspace.id })
    streams = []
    allow(sup_ch).to receive(:stream_from) { |s| streams << s }
    allow(sup_ch).to receive(:stop_all_streams)
    sup_ch.subscribed
    expect(sup_ch.send(:subscription_rejected?)).to be_falsey
    expect(streams).to eq([Omni::MonitorBroadcaster.full_stream(workspace.id),
                           Omni::AccessInvalidation.monitor_user_stream(workspace.id, sup.id)])

    # Restricted supervisor streams :signals (no cross-workgroup leak)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(filter_by_assigned_workgroup: true)
    sup_ch_r = Omni::MonitorChannel.new(fake_conn, 'mon', { token: sup_tok, account_id: workspace.id })
    r_streams = []
    allow(sup_ch_r).to receive(:stream_from) { |s| r_streams << s }
    sup_ch_r.subscribed
    expect(r_streams).to eq([Omni::MonitorBroadcaster.signals_stream(workspace.id),
                             Omni::AccessInvalidation.monitor_user_stream(workspace.id, sup.id)])

    # Periodic revalidate stops streams and rejects when role drops below supervisor (🟡 7)
    Omni::WorkspaceMembership.find_by!(account_id: workspace.id, user_id: sup.id).update!(role: 'agent')
    expect(sup_ch).to receive(:stop_all_streams)
    sup_ch.send(:revalidate)
    expect(sup_ch.send(:subscription_rejected?)).to be(true)
  end

  it 'coalesces 50 burst changes (🟠 1) and 100 message storms (🟡 11), guards cache races (🟡 6), and measures sweepers (🟡 9)' do
    _, admin_h, = provision_user(role: 'admin', email: 'mon.burst@demo.local', sub: 'sub-mon-burst')
    Omni::MonitorSnapshotPublisher.release_debounce_lock!(workspace.id)
    Omni::MonitorSnapshotPublisher.watched!(workspace.id) # a supervisor has the page open

    # 🟠 1: 50 conversation changes in a burst -> <= 3 MonitorBroadcastJob enqueued & last broadcast matches SQL
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear
    contact = Contact.create!(account: workspace, name: 'Burst Customer', email: 'burst@example.test')
    ci = ContactInbox.create!(contact: contact, inbox: web_channel.inbox, source_id: SecureRandom.hex(8))
    50.times do |i|
      Conversation.create!(account: workspace, inbox: web_channel.inbox, contact: contact,
                           contact_inbox: ci, status: i.even? ? :open : :snoozed)
    end
    burst_jobs = ActiveJob::Base.queue_adapter.enqueued_jobs.select { |j| j[:job] == Omni::MonitorBroadcastJob }
    expect(burst_jobs.size).to be_between(1, 3)

    broadcasts = []
    allow(ActionCable.server).to receive(:broadcast) { |stream, payload| broadcasts << [stream, payload] }
    Omni::MonitorBroadcastJob.perform_now(workspace.id, 'burst_end', [])
    full_stream = Omni::MonitorBroadcaster.full_stream(workspace.id)
    full_msg = broadcasts.reverse.find { |s, p| s == full_stream && p[:event] == 'monitor.snapshot' }
    expect(full_msg).to be_present
    expect(full_msg[1][:payload][:overview][:queued]).to eq(25)
    expect(full_msg[1][:payload][:overview][:snoozed]).to eq(25)
    expect(full_msg[1][:payload][:overview][:all]).to eq(50)

    # 🟡 11: 100 incoming customer messages in 1s -> <= 3 MonitorBroadcastJob enqueued
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear
    Omni::MonitorSnapshotPublisher.release_debounce_lock!(workspace.id)
    allow(Rails.configuration.dispatcher).to receive(:dispatch)
    conv = Conversation.where(account_id: workspace.id, status: :open).first
    100.times do |i|
      conv.update_column(:waiting_since, nil) if i.even?
      conv.messages.create!(account: workspace, inbox: web_channel.inbox, sender: contact,
                            message_type: :incoming, content: "Storm msg #{i}")
    end
    storm_jobs = ActiveJob::Base.queue_adapter.enqueued_jobs.select { |j| j[:job] == Omni::MonitorBroadcastJob }
    expect(storm_jobs.size).to be_between(1, 3)

    # 🟡 6: Cache race — advancing version between read and write prevents stale snapshot overwrite
    stale_ver = Omni::MonitorSnapshotPublisher.current_version(workspace.id)
    Omni::MonitorSnapshotPublisher.notify!(account_id: workspace.id, reason: 'newer_commit')
    written = Omni::MonitorSnapshotPublisher.write_snapshot_if_current!(
      account_id: workspace.id, expected_version: stale_ver, snapshot: { overview: { all: 999 } }
    )
    expect(written).to be(false)
    expect(Omni::MonitorSnapshotPublisher.read_cached_snapshot(workspace.id)).to be_nil

    # Phase 2 🟡 9 + Phase 4 🟡 9: monitors_live queue, 5s poll interval, and measured sweeper telemetry
    expect(Omni::CronSchedule.schedule_hash.values.map { |v| v['queue'] }).to all(eq('monitors_live'))
    expect(Omni::CronSchedule.poll_interval_sec).to eq(5)
    Omni::SweeperTelemetry.reset!('disconnect_sweep')
    Omni::SweeperTelemetry.reset!('handover_sweep')
    3.times do |i|
      travel_to(Time.current + (i * 15).seconds) do
        Omni::AgentDisconnectSweepJob.perform_now(workspace.id)
        Omni::HandoverTimeoutSweepJob.perform_now(workspace.id)
      end
    end

    get '/api/omni/v1/monitor/overview', headers: admin_h
    expect(response).to have_http_status(:ok)
    cadence = response.parsed_body.dig('meta', 'cadence')
    expect(cadence['sweeper_queue']).to eq('monitors_live')
    expect(cadence['cron_poll_interval_sec']).to eq(5)
    expect(cadence.dig('disconnect_sweep', 'sample_count')).to eq(2)
    expect(cadence.dig('disconnect_sweep', 'min_gap_sec')).to be >= 0
    puts "\n[OMNI_SWEEPER_TELEMETRY] #{cadence.to_json}\n"
  end

  it 'drains queued work once when resolving a no-queue-entry outbound conversation (agent & supervisor, 🔴 1)' do
    admin, admin_h, = provision_user(role: 'admin', email: 'drain.adm@demo.local', sub: 'sub-dr-adm', name: 'Drain Admin')
    agent, agent_h, = provision_user(role: 'agent', email: 'drain.ag@demo.local', sub: 'sub-dr-ag', name: 'Drain Agent')
    InboxMember.find_or_create_by!(inbox: email_channel.inbox, user: agent)

    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Cap-1 Desk', priority: 1, max_concurrent_conversations: 1,
               member_ids: [agent.id], inbox_ids: [web_channel.inbox_id] },
      actor: admin
    )
    Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')

    # Case 1: Agent resolves outbound conversation (no queue entry) while at cap 1 -> queued chat drains once
    outbound1 = make_conv(inbox: email_channel.inbox, contact_name: 'Outbound One', status: :open,
                          assignee: agent, team: wg.chatwoot_team)
    expect(Omni::QueueEntry.where(conversation_id: outbound1.id)).to be_empty
    queued1 = make_conv(inbox: web_channel.inbox, contact_name: 'Queued Waiting 1', status: :open)
    expect(queued1.reload.assignee_id).to be_nil

    drain_calls = 0
    allow_any_instance_of(Omni::RoutingEngine).to receive(:drain_for_agent!).and_wrap_original do |orig, *args|
      drain_calls += 1
      orig.call(*args)
    end

    post "/api/omni/v1/inbox/conversations/#{outbound1.id}/resolve", headers: agent_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(outbound1.reload).to be_resolved
    # The drain runs in Omni::QueueDrainJob, not inside the request (old-phases review 5)
    expect(queued1.reload.assignee_id).to be_nil
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(queued1.reload.assignee_id).to eq(agent.id)
    expect(drain_calls).to eq(1)

    # Clear queued1 to test Case 2 (supervisor resolve from Realtime Monitor on a no-entry outbound chat)
    queued1.resolved!
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    outbound2 = make_conv(inbox: email_channel.inbox, contact_name: 'Outbound Two', status: :open,
                          assignee: agent, team: wg.chatwoot_team)
    expect(Omni::QueueEntry.where(conversation_id: outbound2.id)).to be_empty
    queued2 = make_conv(inbox: web_channel.inbox, contact_name: 'Queued Waiting 2', status: :open)
    expect(queued2.reload.assignee_id).to be_nil

    drain_calls = 0
    post "/api/omni/v1/monitor/interactions/#{outbound2.id}/resolve", headers: admin_h, as: :json
    expect(response).to have_http_status(:ok)
    expect(outbound2.reload).to be_resolved
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(queued2.reload.assignee_id).to eq(agent.id)
    expect(drain_calls).to eq(1)

    # Case 3: Simultaneous unassign + resolve uses assignee_id_before_last_save to drain once
    queued2.resolved!
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    outbound3 = make_conv(inbox: email_channel.inbox, contact_name: 'Outbound Three', status: :open,
                          assignee: agent, team: wg.chatwoot_team)
    queued3 = make_conv(inbox: web_channel.inbox, contact_name: 'Queued Waiting 3', status: :open)
    expect(queued3.reload.assignee_id).to be_nil

    drain_calls = 0
    outbound3.update!(status: :resolved, assignee_id: nil)
    expect(Omni::QueueDrainJob).to have_been_enqueued.with(workspace.id, nil, agent_id: agent.id)
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(queued3.reload.assignee_id).to eq(agent.id)
    expect(drain_calls).to eq(1)
  end
end
