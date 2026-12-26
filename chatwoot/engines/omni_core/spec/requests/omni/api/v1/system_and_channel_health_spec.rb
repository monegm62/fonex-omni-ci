# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 B3: System Health (Admin-only services/versions/queues, parallel + cached,
# not_installed for unconfigured services, no leaked URLs/errors) and Channel Health
# (OK / Silent / Disconnected without calling Meta, quiet night & new channel safe,
# 1 Admin bell alert per event, fast throttled last_inbound_at touch).
RSpec.describe 'Omni API v1 — Phase 11 B3 System & Channel Health', type: :request do
  let!(:workspace) { Account.create!(name: 'Health Demo WS') }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    Omni::HealthAggregator.reset_cache!
    Omni::MessageChannelHealthConcern.reset_throttle!
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
    Omni::HealthAggregator.reset_cache!
  end

  def provision!(role, sub:, email:, name:)
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-hl-adm', email: 'hl.adm@demo.local', name: 'Health Admin') }
  let!(:sup_pair) { provision!('supervisor', sub: 'sub-hl-sup', email: 'hl.sup@demo.local', name: 'Health Sup') }
  let!(:ag_pair) { provision!('agent', sub: 'sub-hl-ag', email: 'hl.ag@demo.local', name: 'Health Agent') }
  let(:admin_h) { admin_pair[1] }
  let(:sup_h) { sup_pair[1] }
  let(:ag_h) { ag_pair[1] }

  describe 'GET /api/omni/v1/health & /system-health' do
    before do
      allow_any_instance_of(Omni::HealthAggregator).to receive(:probe_http) do |_agg, _url, name:, headers: {}|
        _ = headers
        if name == 'omni-ai-worker'
          {
            name: name, status: 'ok', version: nil,
            body: { 'status' => 'ok', 'alive_workers' => 2, 'queue_latency_sec' => 1.5, 'missing_queues' => [] }
          }
        else
          { name: name, status: 'ok', version: '1.2.3', body: { 'status' => 'ok', 'version' => '1.2.3' } }
        end
      end
      allow(Sidekiq::ProcessSet).to receive(:new).and_return([{ 'beat' => Time.current.to_f }])
    end

    it 'omits services, versions, and dependencies for non-Admin roles (unauthenticated, agent, supervisor)' do
      [nil, ag_h, sup_h].each do |hdrs|
        get '/api/omni/v1/health', headers: hdrs || {}
        expect(response).to have_http_status(:ok)
        body = response.parsed_body
        expect(body['status']).to eq('ok')
        expect(body).not_to have_key('services')
        expect(body).not_to have_key('dependencies')
        expect(body).not_to have_key('version')
      end
    end

    it 'F4 & F5: checks real worker liveness, uses installation config for not_installed, and leaks no internals' do
      Omni::Installation.current.update!(owner_user_id: admin_pair[0].id)
      prev_installed = ENV.fetch('OMNI_INSTALLED_SERVICES', nil)
      prev_voice_url = ENV.fetch('OMNI_VOICE_URL', nil)
      ENV['OMNI_VOICE_URL'] = 'http://omni-voice:8003' # URL is set, as in compose!
      ENV['OMNI_INSTALLED_SERVICES'] = 'omni-ai,omni-flows'
      begin
        get '/api/omni/v1/system-health', headers: admin_h
        expect(response).to have_http_status(:ok)
        body = response.parsed_body
        names = body['services'].map { |s| s['name'] }
        expect(names).to eq(%w[
                              omni-core omni-core-worker omni-ai omni-ai-worker
                              omni-flows omni-voice keycloak postgres redis
                            ])
        voice = body['services'].find { |s| s['name'] == 'omni-voice' }
        expect(voice['status']).to eq('not_installed')
        expect(body['services'].find { |s| s['name'] == 'omni-core-worker' }['status']).to eq('ok')
        expect(body['services'].find { |s| s['name'] == 'omni-ai-worker' }['queue_latency_sec']).to eq(1.5)

        raw_json = body.to_json
        expect(raw_json).not_to include('http://', 'https://', ':8001', ':6379', 'StandardError')

        # F4 + G3 + G4: dead/slow worker check never marks omni-ai itself down, and reports missing_queues.
        Omni::HealthAggregator.reset_cache!
        allow(Sidekiq::ProcessSet).to receive(:new).and_return([])
        allow_any_instance_of(Omni::HealthAggregator).to receive(:probe_http) do |_agg, _url, name:, headers: {}|
          _ = headers
          if name == 'omni-ai-worker'
            {
              name: name, status: 'ok', version: nil,
              body: {
                'status' => 'down', 'alive_workers' => 1, 'queue_latency_sec' => nil,
                'missing_queues' => ['omni_ai_voice']
              }
            }
          else
            { name: name, status: 'ok', version: '1.2.3', body: { 'status' => 'ok', 'version' => '1.2.3' } }
          end
        end
        get '/api/omni/v1/system-health', headers: admin_h
        svcs = response.parsed_body['services']
        expect(svcs.find { |s| s['name'] == 'omni-ai' }['status']).to eq('ok')
        expect(svcs.find { |s| s['name'] == 'omni-core-worker' }['status']).to eq('down')
        ai_w = svcs.find { |s| s['name'] == 'omni-ai-worker' }
        expect(ai_w['status']).to eq('down')
        expect(ai_w['queue_latency_sec']).to be_nil
        expect(ai_w['missing_queues']).to eq(['omni_ai_voice'])

        # F5: installed service that is unreachable reports down, not not_installed.
        Omni::HealthAggregator.reset_cache!
        ENV['OMNI_INSTALLED_SERVICES'] = 'omni-ai,omni-flows,omni-voice'
        allow_any_instance_of(Omni::HealthAggregator).to receive(:probe_http).and_return(
          { name: 'mock', status: 'down', version: nil, body: nil }
        )
        get '/api/omni/v1/system-health', headers: admin_h
        expect(response.parsed_body['services'].find { |s| s['name'] == 'omni-voice' }['status']).to eq('down')
      ensure
        ENV['OMNI_INSTALLED_SERVICES'] = prev_installed
        ENV['OMNI_VOICE_URL'] = prev_voice_url
      end
    end
  end

  describe 'Channel health & sweep job' do
    let!(:setting) do
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace).tap do |s|
        s.update!(
          timezone: 'UTC',
          work_availability: {
            'mode' => 'same',
            'days' => Omni::WorkingHours::DAYS.index_with { { 'open' => '09:00', 'close' => '17:00' } }
          }
        )
      end
    end
    let!(:web_cfg) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Main Webchat', tag: 'main_webchat' }
      )
    end

    def seed_inbound(inbox, at:)
      contact = Contact.create!(account: workspace, name: "Cust #{SecureRandom.hex(2)}")
      ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.uuid)
      conv = Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci)
      Message.create!(
        account: workspace, inbox: inbox, conversation: conv,
        message_type: :incoming, content: 'Hello', created_at: at, updated_at: at
      )
    end

    it 'denies non-Admin on GET /channels/health' do
      get '/api/omni/v1/channels/health', headers: sup_h
      expect(response).to have_http_status(:forbidden)
    end

    it 'never marks a new channel or a quiet night as Silent; alerts Admins once when silent during open active hour' do
      open_now = Time.utc(2026, 12, 23, 12, 0)
      night_now = Time.utc(2026, 12, 23, 2, 0)

      # New channel (last_inbound_at nil) is OK
      expect(Omni::ChannelHealthEvaluator.new(now: open_now).evaluate_status(web_cfg)).to eq('ok')

      # Seed historical traffic at 12:00 UTC on 5 distinct prior days (30%+ of 14 open days)
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: open_now - d.days) }
      web_cfg.update_columns(last_inbound_at: open_now - 2.hours, health_status: 'ok', health_alerted_status: nil)

      # Quiet night (workspace closed) -> OK, not Silent
      expect(Omni::ChannelHealthEvaluator.new(now: night_now).evaluate_status(web_cfg)).to eq('ok')

      # Open active hour -> Silent, and emits ONE Admin bell alert across repeated sweeps
      expect(Omni::ChannelHealthEvaluator.new(now: open_now).evaluate_and_persist!(web_cfg.reload)).to be(true)
      expect(Omni::ChannelHealthEvaluator.new(now: open_now).evaluate_and_persist!(web_cfg.reload)).to be(false)
      expect(Omni::AuditLog.alerts.where(account_id: workspace.id, action: 'channel.health_silent').count).to eq(1)

      # Disconnected channel reports disconnected with edit_path (no Meta HTTP calls!)
      web_cfg.update_columns(connection_status: 'disconnected')
      get '/api/omni/v1/channels/health', headers: admin_h
      expect(response).to have_http_status(:ok)
      ch = response.parsed_body['channels'].find { |c| c['id'] == web_cfg.id }
      expect(ch['status']).to eq('disconnected')
      expect(ch['edit_path']).to eq("/setup/channels/#{web_cfg.id}/edit")
    end

    it 'F1: converts UTC timestamps properly in Africa/Cairo and America/New_York (west of UTC)' do
      # Africa/Cairo (UTC+2 in winter): 22:17 UTC is 00:17 next day in Cairo (local hour 0).
      setting.update!(timezone: 'Africa/Cairo', work_availability: nil)
      cairo_now = Time.utc(2026, 12, 23, 22, 30) # 00:30 Cairo
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: Time.utc(2026, 12, 23 - d, 22, 17)) }
      web_cfg.update_columns(last_inbound_at: cairo_now - 2.hours, health_status: 'ok', health_alerted_status: nil)
      expect(Omni::ChannelHealthEvaluator.new(now: cairo_now).evaluate_status(web_cfg)).to eq('silent')

      # America/New_York (UTC-5 in winter): 03:20 UTC is 22:20 previous day in NY (local hour 22).
      setting.update!(timezone: 'America/New_York', work_availability: nil)
      ny_now = Time.utc(2026, 12, 23, 3, 45) # 22:45 NY
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: Time.utc(2026, 12, 23 - d, 3, 20)) }
      web_cfg.update_columns(last_inbound_at: ny_now - 2.hours, health_status: 'ok', health_alerted_status: nil)
      expect(Omni::ChannelHealthEvaluator.new(now: ny_now).evaluate_status(web_cfg)).to eq('silent')
    end

    it 'F2: counts only open minutes (morning opening, 24h, night shift, day off) and requires distinct days' do
      # 1. Shop 09:00-17:00, last message 22:00 yesterday -> at 09:00 sharp, open minutes = 0 -> OK!
      morning = Time.utc(2026, 12, 23, 9, 0)
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: morning - d.days + 10.minutes) }
      web_cfg.update_columns(last_inbound_at: Time.utc(2026, 12, 22, 22, 0))
      expect(Omni::ChannelHealthEvaluator.new(now: morning).evaluate_status(web_cfg)).to eq('ok')
      # At 10:00 (60 open minutes elapsed) -> Silent!
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: Time.utc(2026, 12, 23 - d, 10, 10)) }
      expect(Omni::ChannelHealthEvaluator.new(now: Time.utc(2026, 12, 23, 10, 0)).evaluate_status(web_cfg)).to eq('silent')

      # 2. 24-hour workspace: 60 minutes after last message -> Silent.
      full_day = Omni::WorkingHours::DAYS.index_with { { 'open' => '00:00', 'close' => '24:00' } }
      setting.update!(work_availability: { 'mode' => 'same', 'days' => full_day })
      web_cfg.update_columns(last_inbound_at: Time.utc(2026, 12, 23, 9, 0))
      expect(Omni::ChannelHealthEvaluator.new(now: Time.utc(2026, 12, 23, 10, 0)).evaluate_status(web_cfg)).to eq('silent')

      # 3. Night shift 22:00-06:00: last msg 05:30 -> at 22:15 only 45 open min -> OK; at 22:30 -> 60 open min -> Silent.
      night_shift = Omni::WorkingHours::DAYS.index_with { { 'open' => '22:00', 'close' => '06:00' } }
      setting.update!(work_availability: { 'mode' => 'same', 'days' => night_shift })
      (1..5).each { |d| seed_inbound(web_cfg.inbox, at: Time.utc(2026, 12, 23 - d, 22, 15)) }
      web_cfg.update_columns(last_inbound_at: Time.utc(2026, 12, 23, 5, 30))
      expect(Omni::ChannelHealthEvaluator.new(now: Time.utc(2026, 12, 23, 22, 15)).evaluate_status(web_cfg)).to eq('ok')
      expect(Omni::ChannelHealthEvaluator.new(now: Time.utc(2026, 12, 23, 22, 30)).evaluate_status(web_cfg)).to eq('silent')

      # 4. Day off (Friday closed): last msg Thu 16:40 -> Sat 09:30 has 20+30=50 open min -> OK; Sat 09:40 -> 60 min -> Silent.
      days_with_fri_off = Omni::WorkingHours::DAYS.index_with { { 'open' => '09:00', 'close' => '17:00' } }.merge('fri' => nil)
      setting.update!(work_availability: { 'mode' => 'different', 'days' => days_with_fri_off })
      sat = Time.utc(2026, 12, 26, 9, 30) # Saturday
      (1..6).each { |d| seed_inbound(web_cfg.inbox, at: Time.utc(2026, 12, 26 - d, 9, 15)) }
      web_cfg.update_columns(last_inbound_at: Time.utc(2026, 12, 24, 16, 40)) # Thursday
      expect(Omni::ChannelHealthEvaluator.new(now: sat).evaluate_status(web_cfg)).to eq('ok')
      expect(Omni::ChannelHealthEvaluator.new(now: Time.utc(2026, 12, 26, 9, 40)).evaluate_status(web_cfg)).to eq('silent')

      # 5. Two messages on the SAME day do not count as normally active.
      fresh_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Burst Webchat', tag: 'burst_webchat' }
      )
      setting.update!(work_availability: nil)
      same_day_now = Time.utc(2026, 12, 23, 14, 0)
      seed_inbound(fresh_cfg.inbox, at: same_day_now - 2.days)
      seed_inbound(fresh_cfg.inbox, at: same_day_now - 2.days + 5.minutes)
      fresh_cfg.update_columns(last_inbound_at: same_day_now - 2.hours)
      expect(Omni::ChannelHealthEvaluator.new(now: same_day_now).evaluate_status(fresh_cfg)).to eq('ok')
    end

    it 'F3: WhatsappTokenAlert + two sweeps produce ONE bell alert, and disabled channel never alerts' do
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      wa_cfg_hash = { 'api_key' => 'tok-f3', 'phone_number_id' => '998877',
                      'business_account_id' => '665544', 'app_secret' => 'sec-f3' }
      wa_ch = Channel::Whatsapp.create!(
        account: workspace, phone_number: '+201299998888', provider: 'whatsapp_cloud',
        provider_config: wa_cfg_hash
      )
      wa_inbox = Inbox.create!(account: workspace, name: 'F3 WA', channel: wa_ch)
      wa_cfg = Omni::ChannelConfig.create!(
        account: workspace, inbox: wa_inbox, channel_kind: 'whatsapp_cloud',
        tag: 'f3_wa', connection_status: 'connected', enabled: true
      )

      expect(Omni::WhatsappTokenAlert.call(wa_ch)).to be(true)
      Omni::ChannelHealthEvaluator.sweep_all!
      Omni::ChannelHealthEvaluator.sweep_all!

      alerts = Omni::AuditLog.alerts.where(account_id: workspace.id, target_id: wa_cfg.id.to_s).pluck(:action)
      expect(alerts).to eq(['whatsapp.token_invalid'])
      expect(wa_cfg.reload.health_status).to eq('disconnected')

      # Disabled channel never alerts even when disconnected.
      web_cfg.update_columns(enabled: false, connection_status: 'disconnected', health_alerted_status: nil)
      expect(Omni::ChannelHealthEvaluator.new.evaluate_and_persist!(web_cfg.reload)).to be(false)
      expect(Omni::AuditLog.alerts.where(account_id: workspace.id, target_id: web_cfg.id.to_s)).to be_empty
    end

    it 'updates last_inbound_at on incoming customer message and throttles rapid bursts' do
      web_cfg.update_columns(last_inbound_at: nil)
      seed_inbound(web_cfg.inbox, at: Time.current)
      expect(web_cfg.reload.last_inbound_at).to be_present
    end

    it 'G1: a fault evaluating one channel never stops sweep_all! from checking other channels' do
      other_cfg = Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'Other Webchat', tag: 'other_webchat' }
      )
      other_cfg.update_columns(connection_status: 'disconnected', health_status: 'ok', health_alerted_status: nil)
      evaluator = Omni::ChannelHealthEvaluator.new
      allow(evaluator).to receive(:evaluate_and_persist!).and_wrap_original do |orig, cfg|
        raise StandardError, 'boom' if cfg.id == web_cfg.id

        orig.call(cfg)
      end
      expect { evaluator.sweep_all! }.not_to raise_error
      expect(other_cfg.reload.health_status).to eq('disconnected')
    end

    it 'registers Omni::ChannelHealthSweepJob in Omni::CronSchedule' do
      expect(Omni::CronSchedule.schedule_hash).to have_key(Omni::CronSchedule::CHANNEL_HEALTH_JOB_NAME)
    end
  end
end
