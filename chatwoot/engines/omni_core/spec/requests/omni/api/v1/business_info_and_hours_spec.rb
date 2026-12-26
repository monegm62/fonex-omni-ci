# frozen_string_literal: true

require 'stringio'
require_relative '../../../../omni_spec_helper'

# Phase 11 P11.3: Business info, safe logo upload, workgroup hours override,
# unified Omni::WorkingHours (overnight, closed days, Africa/Cairo DST, server
# vs workspace timezone), out-of-hours auto-reply (concurrency, AI handover,
# flows, Meta 24h window, stop keyword), handover sweeps, and report parity.
RSpec.describe 'Omni API v1 — P11.3 Business info & unified working hours', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Hours Demo') }
  let(:valid_png) { "\x89PNG\r\n\x1a\n".b + ('0' * 32).b }
  let(:valid_jpg) { "\xFF\xD8\xFF\xE0".b + ('0' * 32).b }
  let(:overnight_schedule) do
    {
      'mode' => 'different',
      'days' => {
        'sun' => nil, 'mon' => { 'open' => '09:00', 'close' => '17:00' },
        'tue' => { 'open' => '09:00', 'close' => '17:00' }, 'wed' => { 'open' => '09:00', 'close' => '17:00' },
        'thu' => { 'open' => '09:00', 'close' => '17:00' }, 'fri' => { 'open' => '22:00', 'close' => '06:00' },
        'sat' => nil
      }
    }
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  def provision!(role, sub:, email:, name: 'Hours User')
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => email, 'name' => name, 'omni_roles' => ["omni_#{role}"])
    hdrs = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
    get '/api/omni/v1/me', headers: hdrs
    expect(response).to have_http_status(:ok)
    [User.find_by!(email: email), hdrs]
  end

  def upload_param(bytes, filename, content_type)
    file = Tempfile.new([File.basename(filename, '.*'), File.extname(filename)])
    file.binmode
    file.write(bytes)
    file.rewind
    Rack::Test::UploadedFile.new(file.path, content_type, true, original_filename: filename)
  end

  let!(:admin_pair) { provision!('admin', sub: 'sub-h-adm', email: 'h.adm@demo.local') }
  let!(:sup_in_pair) { provision!('supervisor', sub: 'sub-h-sup1', email: 'h.sup1@demo.local') }
  let!(:sup_out_pair) { provision!('supervisor', sub: 'sub-h-sup2', email: 'h.sup2@demo.local') }
  let!(:agent_pair) { provision!('agent', sub: 'sub-h-ag', email: 'h.ag@demo.local') }
  let!(:collab_pair) { provision!('collaborator', sub: 'sub-h-col', email: 'h.col@demo.local') }
  let(:admin_h) { admin_pair[1] }
  let(:sup_in_h) { sup_in_pair[1] }
  let(:sup_out_h) { sup_out_pair[1] }
  let(:agent_h) { agent_pair[1] }
  let(:collab_h) { collab_pair[1] }

  describe 'Business info & logo API' do
    it 'keeps the quiet hours, Off by default, and refuses wrong times' do
      get '/api/omni/v1/business-info', headers: admin_h
      expect(response.parsed_body['quiet_hours']).to eq('enabled' => false, 'from' => '22:00', 'to' => '08:00')

      put '/api/omni/v1/business-info', params: { quiet_hours: { enabled: true, from: '23:00', to: '07:30' } }, headers: admin_h, as: :json
      expect(response.parsed_body['quiet_hours']).to eq('enabled' => true, 'from' => '23:00', 'to' => '07:30')
      expect(Omni::AuditLog.where(action: 'workspace.business_info_updated').last.metadata['updated_fields']).to eq(['quiet_hours'])

      [{ from: '07:30' }, { from: 'late' }, { to: '24:00' }].each do |wrong|
        put '/api/omni/v1/business-info', params: { quiet_hours: wrong }, headers: admin_h, as: :json
        expect(response).to have_http_status(:unprocessable_entity)
      end
      put '/api/omni/v1/business-info', params: { quiet_hours: { enabled: false } }, headers: sup_in_h, as: :json
      expect(response).to have_http_status(:forbidden)
    end

    it 'saves business profile and working hours for Admin, denies others, audits without secrets' do
      put '/api/omni/v1/business-info', params: { business_profile: { business_name: 'Denied' } }, headers: sup_in_h, as: :json
      expect(response).to have_http_status(:forbidden)
      put '/api/omni/v1/business-info', params: { business_profile: { business_name: 'Denied' } }, headers: agent_h, as: :json
      expect(response).to have_http_status(:forbidden)
      put '/api/omni/v1/business-info', params: { business_profile: { business_name: 'Denied' } }, headers: collab_h, as: :json
      expect(response).to have_http_status(:forbidden)

      setting = Omni::WorkspaceSetting.find_or_create_by!(account: workspace)
      setting.generate_sales_api_key!

      put '/api/omni/v1/business-info',
          params: {
            business_profile: { business_name: 'Acme Support', website: 'https://acme.example',
                                sales_api_key_digest: 'should-be-dropped' },
            work_availability: overnight_schedule
          },
          headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      body = response.parsed_body
      expect(body['business_profile']['business_name']).to eq('Acme Support')
      expect(body['business_profile']).not_to have_key('sales_api_key_digest')
      expect(body.to_json).not_to include(setting.reload.sales_api_key_digest)
      expect(body['work_availability']).to eq(overnight_schedule)

      audit = Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.business_info_updated').last
      expect(audit).to be_present
      expect(audit.metadata.to_json).not_to include(setting.sales_api_key_digest)

      # Equal open/close rejected.
      bad = { 'mode' => 'same', 'open' => '09:00', 'close' => '09:00' }
      put '/api/omni/v1/business-info', params: { work_availability: bad }, headers: admin_h, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
    end

    it 'accepts real PNG/JPEG <= 2 MB and rejects SVG, spoofed bytes, and oversize files' do
      post '/api/omni/v1/business-info/logo',
           params: { file: upload_param(valid_png, 'logo.png', 'image/png') }, headers: admin_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['content_type']).to eq('image/png')

      get response.parsed_body['logo_url']
      expect(response).to have_http_status(:ok)
      expect(response.content_type).to include('image/png')
      expect(response.headers['X-Content-Type-Options']).to eq('nosniff')

      post '/api/omni/v1/business-info/logo',
           params: { file: upload_param(valid_jpg, 'logo.jpg', 'image/jpeg') }, headers: admin_h
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['content_type']).to eq('image/jpeg')

      # SVG disguised as PNG rejected.
      post '/api/omni/v1/business-info/logo',
           params: { file: upload_param('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'evil.png', 'image/png') },
           headers: admin_h
      expect(response).to have_http_status(:unprocessable_entity)

      # Oversize file rejected.
      oversize = valid_png + ('A' * ((2 * 1024 * 1024) + 1))
      post '/api/omni/v1/business-info/logo',
           params: { file: upload_param(oversize, 'big.png', 'image/png') }, headers: admin_h
      expect(response).to have_http_status(:unprocessable_entity)

      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.business_logo_updated').count).to eq(2)
    end
  end

  describe 'Workgroup hours override API' do
    let!(:wg) do
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'Cairo Desk', priority: 1, member_ids: [sup_in_pair[0].id] }
      )
    end

    it 'allows Admin and assigned Supervisor only, audits writes, and falls back to workspace hours' do
      get '/api/omni/v1/workgroups', headers: admin_h
      expect(response.parsed_body['workgroups'].find { |w| w['id'] == wg.id }['can_manage_hours']).to be(true)
      get '/api/omni/v1/workgroups', headers: sup_in_h
      expect(response.parsed_body['workgroups'].find { |w| w['id'] == wg.id }['can_manage_hours']).to be(true)
      get '/api/omni/v1/workgroups', headers: sup_out_h
      sup_out_wg = response.parsed_body['workgroups'].find { |w| w['id'] == wg.id }
      expect(sup_out_wg['can_manage_hours']).to be(false) if sup_out_wg
      get '/api/omni/v1/workgroups', headers: agent_h
      agent_wg = response.parsed_body['workgroups'].find { |w| w['id'] == wg.id }
      expect(agent_wg['can_manage_hours']).to be(false) if agent_wg

      put "/api/omni/v1/workgroups/#{wg.id}/hours", params: { work_availability: overnight_schedule }, headers: sup_out_h, as: :json
      expect(response).to have_http_status(:forbidden)
      put "/api/omni/v1/workgroups/#{wg.id}/hours", params: { work_availability: overnight_schedule }, headers: agent_h, as: :json
      expect(response).to have_http_status(:forbidden)

      put "/api/omni/v1/workgroups/#{wg.id}/hours", params: { work_availability: overnight_schedule }, headers: sup_in_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['source']).to eq('workgroup')
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workgroup.hours_updated').count).to eq(1)

      put "/api/omni/v1/workgroups/#{wg.id}/hours", params: { work_availability: nil }, headers: admin_h, as: :json
      expect(response).to have_http_status(:ok)
      expect(response.parsed_body['source']).to eq('always_open')
    end
  end

  describe 'Omni::WorkingHours edge cases' do
    let!(:setting) { Omni::WorkspaceSetting.find_or_create_by!(account: workspace) }

    it 'handles overnight windows, closed days, Africa/Cairo DST, and differing server timezone' do
      setting.update!(timezone: 'Africa/Cairo', work_availability: overnight_schedule)

      # 2025-01-10 is Friday in winter (Africa/Cairo = UTC+2).
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 10, 19, 59), account: workspace)).to be(false) # 21:59 Fri
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 10, 20, 0), account: workspace)).to be(true)   # 22:00 Fri
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 10, 22, 30), account: workspace)).to be(true)  # 00:30 Sat
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 11, 3, 59), account: workspace)).to be(true)   # 05:59 Sat
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 11, 4, 0), account: workspace)).to be(false)   # 06:00 Sat
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 12, 10, 0), account: workspace)).to be(false)  # Sunday closed

      # Summer DST (2025-07-07 Monday, Africa/Cairo = UTC+3) vs server in America/Los_Angeles (UTC-7).
      Time.use_zone('America/Los_Angeles') do
        expect(Omni::WorkingHours.open_at?(Time.utc(2025, 7, 7, 5, 59), account: workspace)).to be(false) # 08:59 Cairo
        expect(Omni::WorkingHours.open_at?(Time.utc(2025, 7, 7, 6, 0), account: workspace)).to be(true)   # 09:00 Cairo
        expect(Omni::WorkingHours.open_at?(Time.utc(2025, 7, 7, 13, 59), account: workspace)).to be(true) # 16:59 Cairo
        expect(Omni::WorkingHours.open_at?(Time.utc(2025, 7, 7, 14, 0), account: workspace)).to be(false) # 17:00 Cairo
      end
    end

    it 'lets workgroup hours override workspace hours and defaults unset schedules to always open' do
      expect(Omni::WorkingHours.open_at?(Time.utc(2025, 1, 12, 3, 0), account: workspace)).to be(true)
      setting.update!(timezone: 'UTC', work_availability: { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' })
      wg = Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'Night WG', priority: 1, member_ids: [] }
      )
      wg.update!(work_availability: { 'mode' => 'same', 'open' => '00:00', 'close' => '23:59' })

      closed_time = Time.utc(2025, 1, 12, 3, 0)
      expect(Omni::WorkingHours.open_at?(closed_time, account: workspace)).to be(false)
      expect(Omni::WorkingHours.open_at?(closed_time, account: workspace, workgroup: wg)).to be(true)
    end
  end

  describe 'Out-of-hours reply, handover timers, FlowEvents, and report preservation' do
    let!(:setting) do
      Omni::WorkspaceSetting.find_or_create_by!(account: workspace).tap do |s|
        s.update!(
          timezone: 'UTC',
          supported_locales: %w[en ar],
          default_locale: 'en',
          auto_reply_texts: {
            'en' => { 'out_of_hours' => 'Closed right now EN' },
            'ar' => { 'out_of_hours' => 'مغلق الآن AR' }
          },
          work_availability: { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' }
        )
      end
    end
    let!(:web_cfg) do
      Omni::ChannelProvisioner.new(account: workspace).create!(
        kind: 'webchat', attrs: { name: 'OOH Webchat', tag: 'ooh_webchat' }
      )
    end
    let!(:wg) do
      Omni::WorkgroupManager.new(account: workspace).create!(
        attrs: { name: 'OOH WG', priority: 1, inbox_ids: [web_cfg.inbox_id], member_ids: [agent_pair[0].id] }
      )
    end
    let(:closed_time) { Time.utc(2025, 1, 12, 3, 0) }
    let(:open_time) { Time.utc(2025, 1, 13, 12, 0) }

    it 'replies in the customer language once per session, skips AI inbound until handover, skips stop words and closed 24h window' do
      contact = Contact.create!(account: workspace, name: 'Arabic Cust', additional_attributes: { 'language' => 'ar' })
      ci = ContactInbox.create!(contact: contact, inbox: web_cfg.inbox, source_id: SecureRandom.uuid)
      conv = Conversation.create!(account: workspace, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)

      # Replies in Arabic and conversation still has its queue entry.
      expect(Omni::OutOfHoursReplyService.maybe_send!(conv, now: closed_time)).to be(true)
      expect(Omni::OutOfHoursReplyService.maybe_send!(conv, now: closed_time)).to be(false)
      expect(conv.messages.where(message_type: :outgoing).pluck(:content)).to eq(['مغلق الآن AR'])
      expect(Omni::QueueEntry.where(conversation_id: conv.id)).to exist

      # AI-agent channel defers until handover (stub AI active before creating the conversation).
      allow(Omni::AiChannelRuntime).to receive(:enabled?).and_return(true)
      allow(Omni::AiChannelRuntime).to receive(:assignment_for).and_return({ 'is_active' => true, 'agent_id' => 1 })
      ai_conv = Conversation.create!(account: workspace, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)
      expect(Omni::OutOfHoursReplyService.maybe_send!(ai_conv, reason: :inbound, now: closed_time)).to be(false)
      expect(Omni::OutOfHoursReplyService.maybe_send!(ai_conv, reason: :handover, now: closed_time)).to be(true)

      # Meta 24-hour window closed -> never sends.
      win_conv = Conversation.create!(account: workspace, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)
      allow(win_conv).to receive(:can_reply?).and_return(false)
      expect(Omni::OutOfHoursReplyService.maybe_send!(win_conv, now: closed_time)).to be(false)

      # Campaign stop keyword on WhatsApp -> never sends.
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      wa_channel = Channel::Whatsapp.create!(
        account: workspace, phone_number: '+201234567891', provider: 'whatsapp_cloud',
        provider_config: { 'api_key' => 'fake', 'phone_number_id' => '12345', 'business_account_id' => '67890', 'app_secret' => 'sec' }
      )
      wa_inbox = Inbox.create!(account: workspace, name: 'OOH WA', channel: wa_channel)
      wa_ci = ContactInbox.create!(contact: contact, inbox: wa_inbox, source_id: '201234567892')
      wa_conv = Conversation.create!(account: workspace, inbox: wa_inbox, contact: contact, contact_inbox: wa_ci)
      stop_msg = Message.new(account: workspace, inbox: wa_inbox, conversation: wa_conv,
                             message_type: :incoming, private: false, content: 'STOP')
      expect(Omni::OutOfHoursReplyService.maybe_send!(wa_conv, message: stop_msg, now: closed_time)).to be(false)

      # FlowEvents uses Omni::WorkingHours instead of inbox.out_of_office?.
      emitted = []
      allow(Omni::FlowEvents).to receive(:emit) { |*args| emitted << args }
      Omni::FlowEvents.out_of_hours(conv, now: closed_time)
      Omni::FlowEvents.out_of_hours(conv, now: open_time)
      expect(emitted.size).to eq(1)
      expect(emitted.first[1]).to eq('out_of_working_hours')
    end

    it 'does not send a duplicate out-of-hours reply when flows handle the message' do
      contact = Contact.create!(account: workspace, name: 'Flow Cust')
      ci = ContactInbox.create!(contact: contact, inbox: web_cfg.inbox, source_id: SecureRandom.uuid)
      conv = Conversation.create!(account: workspace, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)
      msg = Message.new(account: workspace, inbox: web_cfg.inbox, conversation: conv,
                        message_type: :incoming, private: false, content: 'Hello')
      allow(Omni::InboundDispatcher).to receive(:ours?).and_return(true)
      allow(Omni::InboundDispatcher).to receive(:enqueue)
      allow(Omni::FlowEvents).to receive(:out_of_hours)

      expect(Omni::OutOfHoursReplyService).not_to receive(:maybe_send!)
      Omni::InboundDispatcher.request!(msg)
    end

    it 'holds handover timeout sweeps outside working hours and records operational_at_enqueue without changing legacy rows' do
      agent = agent_pair[0]
      Omni::AgentStateService.new(account: workspace).transition!(user: agent, state: 'ready')
      contact = Contact.create!(account: workspace, name: 'Timer Cust')
      ci = ContactInbox.create!(contact: contact, inbox: web_cfg.inbox, source_id: SecureRandom.uuid)

      travel_to(closed_time) do
        conv = Conversation.create!(account: workspace, inbox: web_cfg.inbox, contact: contact, contact_inbox: ci)
        entry = Omni::QueueEntry.find_by!(conversation_id: conv.id)
        expect(entry.operational_at_enqueue).to be(false)
        entry.update!(handover_deadline_at: 1.minute.ago)

        expect(Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!(now: closed_time)).to eq(0)
        expect(Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!(now: open_time)).to eq(1)
      end
    end
  end
end

# Kept in its own top-level group so `use_transactional_tests = false` never
# leaks outer request-spec fixtures into subsequent specs.
RSpec.describe 'Omni::OutOfHoursReplyService — concurrent messages (non-transactional)' do
  self.use_transactional_tests = false

  let!(:c_ws) { Account.create!(name: 'Acme OOH Race') }
  let!(:c_setting) do
    Omni::WorkspaceSetting.create!(
      account: c_ws, timezone: 'UTC', supported_locales: %w[en], default_locale: 'en',
      auto_reply_texts: { 'en' => { 'out_of_hours' => 'Only once' } },
      work_availability: { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' }
    )
  end
  let!(:c_cfg) do
    Omni::ChannelProvisioner.new(account: c_ws).create!(kind: 'webchat', attrs: { name: 'Race OOH Web', tag: 'race_ooh_web' })
  end
  let!(:c_contact) { Contact.create!(account: c_ws, name: 'Race Customer') }
  let!(:c_ci) { ContactInbox.create!(contact: c_contact, inbox: c_cfg.inbox, source_id: SecureRandom.uuid) }
  let!(:c_conv) { Conversation.create!(account: c_ws, inbox: c_cfg.inbox, contact: c_contact, contact_inbox: c_ci) }

  after do
    ActiveRecord::Base.connection_pool.with_connection do
      Omni::ConversationEvent.where(account_id: c_ws.id).delete_all
      Message.where(account_id: c_ws.id).delete_all
      Conversation.where(account_id: c_ws.id).delete_all
      ContactInbox.where(inbox_id: c_cfg.inbox_id).delete_all
      Contact.where(account_id: c_ws.id).delete_all
      Omni::ChannelConfig.where(account_id: c_ws.id).delete_all
      c_ws.inboxes.destroy_all
      Omni::WorkspaceSetting.where(account_id: c_ws.id).delete_all
      c_ws.destroy!
    end
  end

  it 'sends exactly one auto-reply when two messages arrive at once outside hours' do
    barrier = Concurrent::CyclicBarrier.new(2)
    results = Concurrent::Array.new
    errors = Concurrent::Array.new
    closed = Time.utc(2025, 1, 12, 3, 0)

    threads = 2.times.map do
      Thread.new do
        ActiveRecord::Base.connection_pool.with_connection do
          conv = Conversation.find(c_conv.id)
          barrier.wait
          results << Omni::OutOfHoursReplyService.maybe_send!(conv, now: closed)
        end
      rescue StandardError => e
        errors << e
      end
    end
    threads.each(&:join)

    expect(errors).to be_empty
    expect(results.count(true)).to eq(1)
    expect(Message.where(conversation_id: c_conv.id, message_type: :outgoing).count).to eq(1)
  end
end
