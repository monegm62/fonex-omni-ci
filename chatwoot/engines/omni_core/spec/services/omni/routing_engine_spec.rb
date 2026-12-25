# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::RoutingEngine do
  let!(:workspace) { Account.create!(name: 'Acme Routing Spec') }
  let!(:break_reason) { Omni::NotReadyReason.create!(account: workspace, name: 'Break') }
  let!(:channel_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat',
      attrs: { name: 'Routing Webchat', tag: 'routing_web' }
    )
  end

  def create_workspace_user(email:, name:)
    user = User.create!(
      email: email,
      name: name,
      display_name: name,
      password: "TestPass1!#{SecureRandom.hex(6)}",
      confirmed_at: Time.current
    )
    AccountUser.create!(account: workspace, user: user, role: :agent)
    Omni::WorkspaceMembership.create!(account: workspace, user: user, role: 'agent')
    user
  end

  def create_open_conversation(contact_name:, locale: 'en')
    contact = Contact.create!(account: workspace, name: contact_name)
    ci = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
    Conversation.create!(
      account: workspace,
      inbox: channel_cfg.inbox,
      contact: contact,
      contact_inbox: ci,
      additional_attributes: { 'visitor_locale' => locale }
    )
  end

  it 'routes higher-priority conversations before lower-priority ones, Ready-only, respecting concurrency cap' do
    agent_ready = create_workspace_user(email: 'r.ready@demo.local', name: 'Ready Agent')
    agent_not_ready = create_workspace_user(email: 'r.notready@demo.local', name: 'Not Ready Agent')

    manager = Omni::WorkgroupManager.new(account: workspace)
    wg_low = manager.create!(attrs: { name: 'Low Priority WG', priority: 7, max_concurrent_conversations: 1,
                                      member_ids: [agent_ready.id, agent_not_ready.id] })
    wg_high = manager.create!(attrs: { name: 'High Priority WG', priority: 1, max_concurrent_conversations: 1,
                                       member_ids: [agent_ready.id, agent_not_ready.id] })

    # Both agents currently Not Ready / Offline -> both conversations stay queued
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_not_ready, state: 'not_ready', not_ready_reason_id: break_reason.id)

    engine = described_class.new(account: workspace)
    conv_low = create_open_conversation(contact_name: 'Low Customer')
    conv_high = create_open_conversation(contact_name: 'High Customer')

    entry_low = engine.route_conversation!(conv_low, workgroup: wg_low)
    entry_high = engine.route_conversation!(conv_high, workgroup: wg_high)
    expect(entry_low.status).to eq('queued')
    expect(entry_high.status).to eq('queued')
    expect(conv_low.reload.assignee_id).to be_nil
    expect(conv_high.reload.assignee_id).to be_nil

    # Agent transitions to Ready -> cap is 1 -> MUST receive Priority 1 conversation first!
    state_svc.transition!(user: agent_ready, state: 'ready')
    expect(conv_high.reload.assignee_id).to eq(agent_ready.id)
    expect(entry_high.reload.status).to eq('assigned')
    expect(conv_low.reload.assignee_id).to be_nil
    expect(entry_low.reload.status).to eq('queued')

    # Not Ready agent NEVER receives anything
    expect(Conversation.where(assignee_id: agent_not_ready.id)).to be_empty

    # Resolving high-priority conversation frees capacity -> low-priority conversation auto-drains to Ready agent!
    # The drain runs in Omni::QueueDrainJob, not inside the resolving request (old-phases review 5).
    conv_high.resolved!
    expect(entry_high.reload.status).to eq('completed')
    expect(conv_low.reload.assignee_id).to be_nil
    expect(Omni::QueueDrainJob).to have_been_enqueued.with(workspace.id, nil, agent_id: agent_ready.id)
    perform_enqueued_jobs(only: Omni::QueueDrainJob)
    expect(conv_low.reload.assignee_id).to eq(agent_ready.id)
    expect(entry_low.reload.status).to eq('assigned')
  end

  it 'supports round_robin, skill-based routing, allow_agent_readiness, and Handover Timeout re-routing' do
    agent_a = create_workspace_user(email: 'rr.a@demo.local', name: 'Agent Alpha')
    agent_b = create_workspace_user(email: 'rr.b@demo.local', name: 'Agent Beta')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')
    state_svc.transition!(user: agent_b, state: 'ready')

    manager = Omni::WorkgroupManager.new(account: workspace)
    wg = manager.create!(
      attrs: {
        name: 'Skill & Handover WG',
        priority: 2,
        allow_agent_readiness: true,
        routing_strategy: 'skill',
        max_concurrent_conversations: 3,
        handover_timeout_sec: 30,
        inbox_ids: [channel_cfg.inbox_id],
        members: [
          { user_id: agent_a.id, skills: %w[arabic billing], agent_ready: true },
          { user_id: agent_b.id, skills: %w[arabic billing], agent_ready: true }
        ]
      }
    )
    rule = wg.routing_rules.first
    rule.update!(conditions: { 'required_skills' => ['billing'] })

    # New conversation auto-routes via ConversationRoutingConcern to agent_a (first eligible)
    conv = create_open_conversation(contact_name: 'Billing Visitor')
    entry = Omni::QueueEntry.find_by!(conversation_id: conv.id)
    expect(entry.status).to eq('assigned')
    first_assignee = entry.assigned_user_id
    expect([agent_a.id, agent_b.id]).to include(first_assignee)

    # Simulate Handover Timeout (30s elapsed without agent reply) -> re-routes to the OTHER Ready agent!
    entry.update!(handover_deadline_at: 5.seconds.ago)
    Omni::HandoverTimeoutSweepJob.perform_now(workspace.id)

    entry.reload
    expect(entry.handover_count).to eq(1)
    expect(entry.status).to eq('assigned')
    expect(entry.assigned_user_id).not_to eq(first_assignee)
    expect(conv.reload.assignee_id).to eq(entry.assigned_user_id)

    # Disabling per-workgroup readiness excludes agent_b when allow_agent_readiness is true
    state_svc.transition!(user: agent_b, state: 'ready', workgroup_readiness: { wg.id => false })
    expect(wg.workgroup_members.find_by!(user_id: agent_b.id).agent_ready).to be(false)
  end

  it 'alternates assignments under round_robin strategy and drains queues via QueueDrainJob' do
    agent_a = create_workspace_user(email: 'rr2.a@demo.local', name: 'Agent Alpha')
    agent_b = create_workspace_user(email: 'rr2.b@demo.local', name: 'Agent Beta')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')
    state_svc.transition!(user: agent_b, state: 'ready')

    manager = Omni::WorkgroupManager.new(account: workspace)
    wg_rr = manager.create!(
      attrs: {
        name: 'Round Robin WG',
        priority: 4,
        routing_strategy: 'round_robin',
        max_concurrent_conversations: 5,
        member_ids: [agent_a.id, agent_b.id]
      }
    )
    engine = described_class.new(account: workspace)
    c1 = create_open_conversation(contact_name: 'RR 1')
    c2 = create_open_conversation(contact_name: 'RR 2')
    e1 = engine.route_conversation!(c1, workgroup: wg_rr)
    e2 = engine.route_conversation!(c2, workgroup: wg_rr)
    expect([e1.assigned_user_id, e2.assigned_user_id].uniq.length).to eq(2)

    expect { Omni::QueueDrainJob.perform_now(workspace.id, wg_rr.id) }.not_to raise_error
    expect { Omni::QueueDrainJob.perform_now(workspace.id) }.not_to raise_error
  end

  it 'enforces concurrency cap under agent-row lock and falls through to the next candidate (🟠 4)' do
    agent_a = create_workspace_user(email: 'cap.a@demo.local', name: 'Cap Agent A')
    agent_b = create_workspace_user(email: 'cap.b@demo.local', name: 'Cap Agent B')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')
    state_svc.transition!(user: agent_b, state: 'ready')

    manager = Omni::WorkgroupManager.new(account: workspace)
    wg = manager.create!(
      attrs: {
        name: 'Cap Lock WG',
        priority: 2,
        max_concurrent_conversations: 2,
        member_ids: [agent_a.id, agent_b.id]
      }
    )

    # Pre-assign 1 open conversation to agent_a (now at cap - 1 = 1/2) and 1 to agent_b (1/2)
    existing_a = create_open_conversation(contact_name: 'Existing A')
    existing_a.update!(assignee_id: agent_a.id, team_id: wg.chatwoot_team_id)
    existing_b = create_open_conversation(contact_name: 'Existing B')
    existing_b.update!(assignee_id: agent_b.id, team_id: wg.chatwoot_team_id)

    # Sequential routing when agent_a is at cap - 1: 1st goes to agent_a, 2nd sees commit and goes to agent_b, 3rd queues
    engine = described_class.new(account: workspace)
    c1 = create_open_conversation(contact_name: 'Cap Conv 1')
    c2 = create_open_conversation(contact_name: 'Cap Conv 2')
    c3 = create_open_conversation(contact_name: 'Cap Conv 3')

    e1 = engine.route_conversation!(c1, workgroup: wg)
    e2 = engine.route_conversation!(c2, workgroup: wg)
    e3 = engine.route_conversation!(c3, workgroup: wg)

    expect(e1.assigned_user_id).to eq(agent_a.id)
    expect(e2.assigned_user_id).to eq(agent_b.id)
    expect(e3.status).to eq('queued')
    expect(Conversation.where(account: workspace, status: :open, assignee_id: agent_a.id).count).to eq(2)
    expect(Conversation.where(account: workspace, status: :open, assignee_id: agent_b.id).count).to eq(2)

    # Clear queued c3 first so resolving existing_a/b frees slots cleanly for the concurrent-race test below
    c3.resolved!

    # Simulate a concurrent commit filling agent_a right before lock re-count -> must fall through to agent_b
    existing_a.resolved!
    existing_b.resolved!
    c4 = create_open_conversation(contact_name: 'Concurrent Race Conv')
    racing_conv = create_open_conversation(contact_name: 'Other Tx Winner')

    injected = false
    allow(Omni::AgentState).to receive(:lock).and_wrap_original do |orig, *args|
      unless injected
        injected = true
        racing_conv.update!(assignee_id: agent_a.id, team_id: wg.chatwoot_team_id)
      end
      orig.call(*args)
    end

    e4 = engine.route_conversation!(c4, workgroup: wg)
    expect(e4.assigned_user_id).to eq(agent_b.id)
    expect(Conversation.where(account: workspace, status: :open, assignee_id: agent_a.id).count).to eq(2)
  end

  it 'clears handover exclusions to start a new round once all Ready members have timed out (🟠 5)' do
    agent_a = create_workspace_user(email: 'ho.a@demo.local', name: 'Handover A')
    agent_b = create_workspace_user(email: 'ho.b@demo.local', name: 'Handover B')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')
    state_svc.transition!(user: agent_b, state: 'ready')

    manager = Omni::WorkgroupManager.new(account: workspace)
    wg = manager.create!(
      attrs: {
        name: 'Handover Cycle WG',
        priority: 1,
        handover_timeout_sec: 30,
        max_concurrent_conversations: 3,
        member_ids: [agent_a.id, agent_b.id]
      }
    )

    engine = described_class.new(account: workspace)
    conv = create_open_conversation(contact_name: 'Handover Customer')
    entry = engine.route_conversation!(conv, workgroup: wg)
    first_agent = entry.assigned_user_id

    # 1st timeout sweep -> hands over to the second member
    entry.update!(handover_deadline_at: 5.seconds.ago)
    engine.sweep_handover_timeouts!
    entry.reload
    second_agent = entry.assigned_user_id
    expect(entry.status).to eq('assigned')
    expect(entry.handover_count).to eq(1)
    expect(second_agent).not_to eq(first_agent)

    # 2nd timeout sweep -> both members timed out -> clears exclusions and starts round 2 (never stuck queued!)
    entry.update!(handover_deadline_at: 5.seconds.ago)
    engine.sweep_handover_timeouts!
    entry.reload
    expect(entry.status).to eq('assigned')
    expect(entry.handover_count).to eq(2)
    expect(entry.excluded_user_ids).to eq([])
    expect(entry.assigned_user_id).to eq(first_agent)

    # 3rd timeout sweep -> continues cycling cleanly
    entry.update!(handover_deadline_at: 5.seconds.ago)
    engine.sweep_handover_timeouts!
    entry.reload
    expect(entry.status).to eq('assigned')
    expect(entry.handover_count).to eq(3)
    expect(entry.assigned_user_id).to eq(second_agent)
  end

  it 'hands over on timeout when the assigned agent only wrote a private note (old-phases review 7)' do
    agent_a = create_workspace_user(email: 'note.a@demo.local', name: 'Note A')
    agent_b = create_workspace_user(email: 'note.b@demo.local', name: 'Note B')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')
    state_svc.transition!(user: agent_b, state: 'ready')
    wg = Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: { name: 'Note Handover WG', priority: 1, handover_timeout_sec: 30,
               max_concurrent_conversations: 3, member_ids: [agent_a.id, agent_b.id] }
    )
    engine = described_class.new(account: workspace)
    conv = create_open_conversation(contact_name: 'Note Customer')
    entry = engine.route_conversation!(conv, workgroup: wg)
    first_agent = User.find(entry.assigned_user_id)

    # A private note is not a reply to the customer: the timer must still fire.
    Message.create!(account: workspace, inbox: channel_cfg.inbox, conversation: conv, message_type: :outgoing,
                    private: true, sender: first_agent, content: 'taking this')
    entry.update!(handover_deadline_at: 5.seconds.ago)
    expect(engine.sweep_handover_timeouts!).to eq(1)
    entry.reload
    expect(entry.handover_count).to eq(1)
    expect(entry.assigned_user_id).not_to eq(first_agent.id)

    # A public reply from the new assignee does disarm the timer.
    second_agent = User.find(entry.assigned_user_id)
    Message.create!(account: workspace, inbox: channel_cfg.inbox, conversation: conv, message_type: :outgoing,
                    private: false, sender: second_agent, content: 'Hello, how can I help?')
    entry.update!(handover_deadline_at: 5.seconds.ago)
    expect(engine.sweep_handover_timeouts!).to eq(0)
    entry.reload
    expect(entry.handover_count).to eq(1)
    expect(entry.assigned_user_id).to eq(second_agent.id)
    expect(entry.handover_deadline_at).to be_nil
  end

  it 're-routes reopened conversations when the previous assignee is no longer Ready (🟡 6)' do
    agent_a = create_workspace_user(email: 'reopen.a@demo.local', name: 'Reopen A')
    agent_b = create_workspace_user(email: 'reopen.b@demo.local', name: 'Reopen B')
    state_svc = Omni::AgentStateService.new(account: workspace)
    state_svc.transition!(user: agent_a, state: 'ready')

    manager = Omni::WorkgroupManager.new(account: workspace)
    manager.create!(
      attrs: {
        name: 'Reopen Routing WG',
        priority: 1,
        inbox_ids: [channel_cfg.inbox_id],
        member_ids: [agent_a.id, agent_b.id]
      }
    )

    conv = create_open_conversation(contact_name: 'Returning Customer')
    expect(conv.reload.assignee_id).to eq(agent_a.id)

    # Resolve while agent_a is Ready -> reopen while agent_a is STILL Ready -> keeps agent_a
    conv.resolved!
    conv.open!
    expect(conv.reload.assignee_id).to eq(agent_a.id)

    # Resolve again, agent_a goes offline, agent_b becomes Ready -> reopen MUST re-route to agent_b
    conv.resolved!
    state_svc.transition!(user: agent_a, state: 'offline')
    state_svc.transition!(user: agent_b, state: 'ready')
    conv.open!

    expect(conv.reload.assignee_id).to eq(agent_b.id)
    active_entry = Omni::QueueEntry.for_account(workspace.id).where(conversation_id: conv.id).active.first
    expect(active_entry).to be_present
    expect(active_entry.assigned_user_id).to eq(agent_b.id)
  end

  it 'logs routing failures at error level and enqueues ConversationRouteRetryJob so conversations are not lost (🟡 7)' do
    agent = create_workspace_user(email: 'retry.a@demo.local', name: 'Retry Agent')
    Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')
    Omni::WorkgroupManager.new(account: workspace).create!(
      attrs: {
        name: 'Retry WG',
        priority: 1,
        inbox_ids: [channel_cfg.inbox_id],
        member_ids: [agent.id]
      }
    )

    fail_once = true
    allow_any_instance_of(Omni::RoutingEngine).to receive(:route_conversation!).and_wrap_original do |orig, *args, **kwargs|
      if fail_once
        fail_once = false
        raise StandardError, 'transient routing outage'
      end
      orig.call(*args, **kwargs)
    end

    expect(Rails.logger).to receive(:error).with(/Route failed on create.*transient routing outage/)

    conv = nil
    expect do
      conv = create_open_conversation(contact_name: 'Retry Visitor')
    end.to have_enqueued_job(Omni::ConversationRouteRetryJob).with(workspace.id, kind_of(Integer))

    expect(conv.reload.assignee_id).to be_nil

    # Executing the enqueued retry job recovers and assigns the conversation
    retry_job = ActiveJob::Base.queue_adapter.enqueued_jobs.find do |job|
      job['job_class'] == 'Omni::ConversationRouteRetryJob'
    end
    expect(retry_job).to be_present
    ActiveJob::Base.execute(retry_job)
    expect(conv.reload.assignee_id).to eq(agent.id)
  end

  it 'marks unassigned queued entries abandoned on resolve and records routed, assigned, and handover_timeout events (🟠 1)' do
    agent = create_workspace_user(email: 'events.a@demo.local', name: 'Events Agent')
    manager = Omni::WorkgroupManager.new(account: workspace)
    wg = manager.create!(
      attrs: { name: 'Events WG', priority: 1, handover_timeout_sec: 30, member_ids: [agent.id] }
    )
    engine = described_class.new(account: workspace)

    # 1) Queued conversation resolved before assignment -> status: 'abandoned' + abandoned_at + routed event
    conv_queued = create_open_conversation(contact_name: 'Queued Visitor')
    entry_q = engine.route_conversation!(conv_queued, workgroup: wg)
    expect(entry_q.status).to eq('queued')
    expect(Omni::ConversationEvent.where(conversation_id: conv_queued.id, event_type: 'routed')).to exist

    conv_queued.resolved!
    entry_q.reload
    expect(entry_q.status).to eq('abandoned')
    expect(entry_q.abandoned_at).to be_present

    # 2) Ready agent receives conversation -> routed + assigned events; timeout -> handover_timeout event with missed_user_id
    Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')
    conv_assigned = create_open_conversation(contact_name: 'Assigned Visitor')
    entry_a = engine.route_conversation!(conv_assigned, workgroup: wg)
    expect(entry_a.status).to eq('assigned')
    expect(Omni::ConversationEvent.where(conversation_id: conv_assigned.id, event_type: 'routed')).to exist
    expect(Omni::ConversationEvent.where(conversation_id: conv_assigned.id, event_type: 'assigned', actor_user_id: agent.id)).to exist

    entry_a.update!(handover_deadline_at: 5.seconds.ago)
    engine.sweep_handover_timeouts!
    miss_ev = Omni::ConversationEvent.find_by(conversation_id: conv_assigned.id, event_type: 'handover_timeout')
    expect(miss_ev).to be_present
    expect(miss_ev.actor_user_id).to eq(agent.id)
    expect(miss_ev.metadata['missed_user_id']).to eq(agent.id)
    expect(miss_ev.metadata['workgroup_id']).to eq(wg.id)
  end
end
