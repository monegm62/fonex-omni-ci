# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'Phase 2 Review Fixes — Cron Schedule (🔴 1), Inbox Visibility (🔴 2), Proxy IP Rate Limits (🟠 3)',
               type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Phase2 Review Demo') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def auth_headers(role: 'supervisor', email: 'rev.sup@demo.local', sub: 'sub-rev-sup')
    token = OmniJwtTestHelper.build_token(
      'sub' => sub,
      'email' => email,
      'name' => "#{role.capitalize} Demo",
      'omni_roles' => ["omni_#{role}"]
    )
    { 'Authorization' => "Bearer #{token}" }
  end

  let!(:channel_cfg) do
    Omni::ChannelProvisioner.new(account: workspace).create!(
      kind: 'webchat',
      attrs: { name: 'Review Webchat', tag: 'review_web' }
    )
  end

  describe '🔴 1 — Sidekiq-Cron registration and scheduled disconnect timeout' do
    after do
      if defined?(Sidekiq::Cron::Job)
        Sidekiq::Cron::Job.destroy(Omni::CronSchedule::DISCONNECT_JOB_NAME)
        Sidekiq::Cron::Job.destroy(Omni::CronSchedule::HANDOVER_JOB_NAME)
      end
    end

    it 'registers disconnect and handover sweepers in sidekiq-cron with expected class and schedule' do
      allow(Sidekiq).to receive(:server?).and_return(true)
      errors = Omni::CronSchedule.register!
      expect(errors).to be_empty

      disconnect_job = Sidekiq::Cron::Job.find(Omni::CronSchedule::DISCONNECT_JOB_NAME)
      handover_job = Sidekiq::Cron::Job.find(Omni::CronSchedule::HANDOVER_JOB_NAME)

      expect(disconnect_job).to be_present
      expect(disconnect_job.klass).to eq('Omni::AgentDisconnectSweepJob')
      expect(disconnect_job.cron).to eq('*/15 * * * * *')
      expect(disconnect_job.valid?).to be(true)

      expect(handover_job).to be_present
      expect(handover_job.klass).to eq('Omni::HandoverTimeoutSweepJob')
      expect(handover_job.cron).to eq('*/15 * * * * *')
      expect(handover_job.valid?).to be(true)
    end

    it 'marks a silent agent disconnected via the scheduled cron job and stops routing new chats to them' do
      Omni::CronSchedule.register!(force: true)
      sup_headers = auth_headers(role: 'supervisor', email: 'cron.sup@demo.local', sub: 'sub-cron-sup')
      agent_headers = auth_headers(role: 'agent', email: 'cron.agent@demo.local', sub: 'sub-cron-agent')

      # Provision agent and configure 30s disconnect timeout
      get '/api/omni/v1/me', headers: agent_headers
      agent_user = User.find_by!(email: 'cron.agent@demo.local')

      patch '/api/omni/v1/livechat-settings',
            params: { agent_disconnect_timeout_sec: 30 },
            headers: sup_headers,
            as: :json
      expect(response).to have_http_status(:ok)

      post '/api/omni/v1/workgroups',
           params: {
             name: 'Cron Sweep Desk',
             priority: 1,
             inbox_ids: [channel_cfg.inbox_id],
             member_ids: [agent_user.id]
           },
           headers: sup_headers,
           as: :json
      expect(response).to have_http_status(:created)

      patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: agent_headers, as: :json
      expect(response).to have_http_status(:ok)

      # Advance past the 30s timeout without any heartbeat and fire the registered sidekiq-cron job
      cron_job = Sidekiq::Cron::Job.find(Omni::CronSchedule::DISCONNECT_JOB_NAME)
      travel_to(45.seconds.from_now) do
        perform_enqueued_jobs { cron_job.enqueue! }

        get '/api/omni/v1/agent-state', headers: agent_headers
        expect(response).to have_http_status(:ok)
        expect(response.parsed_body.dig('agent_state', 'state')).to eq('disconnected')

        # Incoming conversation on the routed inbox must remain queued (NOT assigned to disconnected agent)
        contact = Contact.create!(account: workspace, name: 'After Disconnect Visitor')
        ci = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
        conv = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact, contact_inbox: ci)

        expect(conv.reload.assignee_id).to be_nil
        get '/api/omni/v1/queue-entries', headers: sup_headers
        entry = response.parsed_body['queue_entries'].find { |e| e['conversation_id'] == conv.id }
        expect(entry).to be_present
        expect(entry['status']).to eq('queued')
      end
    end
  end

  describe '🔴 2 — Synced InboxMember visibility for routed agents while preserving manual admin memberships' do
    let!(:manual_channel_cfg) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat',
        attrs: { name: 'Manual Inbox Channel', tag: 'manual_inbox_web' }
      )
    end

    it 'grants InboxMember access so Chatwoot conversations API returns routed chats, and preserves manual memberships' do
      sup_headers = auth_headers(role: 'supervisor', email: 'vis.sup@demo.local', sub: 'sub-vis-sup')
      agent_headers = auth_headers(role: 'agent', email: 'vis.agent@demo.local', sub: 'sub-vis-agent')

      get '/api/omni/v1/me', headers: agent_headers
      agent_user = User.find_by!(email: 'vis.agent@demo.local')
      expect(AccountUser.find_by!(account: workspace, user: agent_user).role).to eq('agent')

      # Agent is NOT an InboxMember of channel_cfg.inbox, but IS a manual InboxMember of manual_channel_cfg.inbox
      expect(InboxMember.exists?(inbox_id: channel_cfg.inbox_id, user_id: agent_user.id)).to be(false)
      InboxMember.create!(inbox: manual_channel_cfg.inbox, user: agent_user)

      post '/api/omni/v1/workgroups',
           params: {
             name: 'Inbox Sync Desk',
             priority: 1,
             inbox_ids: [channel_cfg.inbox_id, manual_channel_cfg.inbox_id],
             member_ids: [agent_user.id]
           },
           headers: sup_headers,
           as: :json
      expect(response).to have_http_status(:created)
      wg_id = response.parsed_body.dig('workgroup', 'id')

      # Omni created InboxMember for channel_cfg.inbox and tracked ONLY that one
      expect(InboxMember.exists?(inbox_id: channel_cfg.inbox_id, user_id: agent_user.id)).to be(true)
      expect(Omni::ManagedInboxMember.exists?(inbox_id: channel_cfg.inbox_id, user_id: agent_user.id)).to be(true)
      expect(Omni::ManagedInboxMember.exists?(inbox_id: manual_channel_cfg.inbox_id, user_id: agent_user.id)).to be(false)

      patch '/api/omni/v1/agent-state', params: { state: 'ready' }, headers: agent_headers, as: :json
      expect(response).to have_http_status(:ok)

      # Create a new conversation -> auto-routed to agent_user
      contact = Contact.create!(account: workspace, name: 'Visible Customer')
      ci = ContactInbox.create!(contact: contact, inbox: channel_cfg.inbox, source_id: SecureRandom.uuid)
      conv = Conversation.create!(account: workspace, inbox: channel_cfg.inbox, contact: contact, contact_inbox: ci)
      expect(conv.reload.assignee_id).to eq(agent_user.id)

      # Chatwoot's conversations list API for this :agent user MUST return the routed conversation
      get "/api/v1/accounts/#{workspace.id}/conversations",
          headers: agent_user.create_new_auth_token,
          as: :json
      expect(response).to have_http_status(:ok)
      returned_ids = response.parsed_body.dig('data', 'payload').map { |item| item['id'] }
      expect(returned_ids).to include(conv.display_id)

      # Removing agent from the workgroup revokes ONLY the Omni-managed InboxMember, NEVER the manual one
      patch "/api/omni/v1/workgroups/#{wg_id}",
            params: { member_ids: [] },
            headers: sup_headers,
            as: :json
      expect(response).to have_http_status(:ok)
      expect(InboxMember.exists?(inbox_id: channel_cfg.inbox_id, user_id: agent_user.id)).to be(false)
      expect(Omni::ManagedInboxMember.exists?(inbox_id: channel_cfg.inbox_id, user_id: agent_user.id)).to be(false)
      expect(InboxMember.exists?(inbox_id: manual_channel_cfg.inbox_id, user_id: agent_user.id)).to be(true)
    end
  end

  describe '🟠 3 — Rack::Attack uses req.remote_ip so distinct X-Forwarded-For clients behind a trusted proxy get separate buckets' do
    around do |example|
      prev_enabled = Rack::Attack.enabled
      prev_store = Rack::Attack.cache.store
      prev_sessions = ENV.fetch('OMNI_RATE_LIMIT_WIDGET_SESSIONS', nil)
      prev_webhook = ENV.fetch('OMNI_RATE_LIMIT_META_WEBHOOK', nil)

      Rack::Attack.enabled = true
      Rack::Attack.cache.store = ActiveSupport::Cache::MemoryStore.new
      ENV['OMNI_RATE_LIMIT_WIDGET_SESSIONS'] = '2'
      ENV.delete('OMNI_RATE_LIMIT_META_WEBHOOK')
      travel_to(Time.utc(2026, 12, 15, 10, 0, 10)) { example.run }
    ensure
      Rack::Attack.enabled = prev_enabled
      Rack::Attack.cache.store = prev_store
      ENV['OMNI_RATE_LIMIT_WIDGET_SESSIONS'] = prev_sessions
      ENV['OMNI_RATE_LIMIT_META_WEBHOOK'] = prev_webhook
    end

    it 'isolates X-Forwarded-For client buckets behind a trusted proxy and uses a high default ceiling for Meta webhooks' do
      wt = channel_cfg.inbox.channel.website_token
      trusted_proxy_env = { 'REMOTE_ADDR' => '10.0.0.5' }
      client_a = { 'X-Forwarded-For' => '198.51.100.10' }
      client_b = { 'X-Forwarded-For' => '198.51.100.20' }

      2.times do
        post "/api/omni/v1/widget/#{wt}/sessions", params: { name: 'Client A' }, headers: client_a, env: trusted_proxy_env
        expect(response).to have_http_status(:ok)
      end

      # Client A hits 429 on 3rd request
      post "/api/omni/v1/widget/#{wt}/sessions", params: { name: 'Client A 3' }, headers: client_a, env: trusted_proxy_env
      expect(response).to have_http_status(:too_many_requests)

      # Client B behind the exact same proxy (10.0.0.5) has its own bucket and succeeds
      post "/api/omni/v1/widget/#{wt}/sessions", params: { name: 'Client B' }, headers: client_b, env: trusted_proxy_env
      expect(response).to have_http_status(:ok)

      # Meta webhook throttle default ceiling is high (30,000/min) so bursts are not falsely 429'd
      meta_throttle = Rack::Attack.throttles.fetch('omni/webhooks/meta/ip')
      expect(meta_throttle.limit.call(nil)).to eq(30_000)
    end
  end
end
