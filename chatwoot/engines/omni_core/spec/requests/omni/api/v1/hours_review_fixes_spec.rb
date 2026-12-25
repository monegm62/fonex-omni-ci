# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Phase 11 part A review of the hours work. Customer messages are real incoming rows, so
# Chatwoot's and Omni's own callbacks run in their real order.
RSpec.describe 'Omni P11.3 review fixes — working hours', type: :request do
  include ActiveJob::TestHelper
  include ActiveSupport::Testing::TimeHelpers

  let!(:workspace) { Account.create!(name: 'Acme Hours Review') }
  let(:closed_time) { Time.utc(2025, 1, 12, 3, 0) } # a Sunday, 03:00
  let(:nine_to_five) { { 'mode' => 'same', 'open' => '09:00', 'close' => '17:00' } }
  let(:web) do
    Omni::ChannelProvisioner.new(account: workspace).create!(kind: 'webchat', attrs: { name: 'Review Web', tag: 'review_web' })
  end
  let(:inbox) { web.inbox }

  around do |example|
    with_modified_env(OMNI_DEFAULT_WORKSPACE_ID: workspace.id.to_s, OMNI_AI_ENABLED: 'false',
                      OMNI_SERVICE_TOKEN_SECRET: 'review-ai-secret',
                      OMNI_FLOWS_SERVICE_TOKEN_SECRET: 'review-flows-secret', OMNI_FLOWS_URL: 'http://omni-flows.test') do
      travel_to(closed_time) { example.run }
    end
  end

  def omni_hours!(schedule = nine_to_five)
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(
      timezone: 'UTC', supported_locales: %w[en ar], default_locale: 'en', work_availability: schedule,
      auto_reply_texts: { 'en' => { 'out_of_hours' => 'Closed EN' }, 'ar' => { 'out_of_hours' => 'Closed AR' } }
    )
  end

  def conversation(on: inbox, source_id: SecureRandom.hex(8), **attrs)
    contact = Contact.create!(account: workspace, name: 'Review Customer')
    link = ContactInbox.create!(contact: contact, inbox: on, source_id: source_id)
    Conversation.create!(account: workspace, inbox: on, contact: contact, contact_inbox: link, **attrs)
  end

  def customer!(conv, content = 'Hello', **attrs)
    conv.messages.create!(account: workspace, inbox: conv.inbox, sender: conv.contact, message_type: :incoming,
                          content: content, **attrs)
  end

  def notices(conv)
    conv.messages.where(message_type: :outgoing, private: false).reorder(:id)
        .select { |message| message.content_attributes['omni_kind'] == 'out_of_hours' }.map(&:content)
  end

  def person
    user = User.create!(email: "hours.#{SecureRandom.hex(3)}@demo.local", name: 'Hours Agent',
                        password: "TestPass1!#{SecureRandom.hex(4)}", confirmed_at: Time.current)
    AccountUser.create!(account: workspace, user: user, role: :agent)
    InboxMember.create!(inbox: inbox, user: user)
    user
  end

  describe 'a returning customer (finding 1)' do
    it 'is answered again after each resolve, without a flow, also on a chat an agent once held' do
      omni_hours!
      conv = conversation
      customer!(conv)
      expect(notices(conv)).to eq(['Closed EN'])

      conv.reload.update!(assignee: person)
      travel(1.minute)
      conv.update!(status: :resolved)
      travel(1.minute)
      customer!(conv.reload)

      expect(conv.reload.status).to eq('open')
      expect(notices(conv)).to eq(['Closed EN', 'Closed EN'])
      expect(Omni::ConversationEvent.where(conversation_id: conv.id, event_type: 'resolved').count).to eq(1)
    end
  end

  describe 'a chat an agent handles (finding 2)' do
    before { omni_hours! }

    def ready!(user)
      Omni::AgentStateService.new(account: workspace).transition!(user: user, state: 'ready', routing_effects: false)
      user
    end

    def assigned_to(user)
      conversation.tap { |conv| conv.update!(assignee: user) }
    end

    def reply!(conv, user, **attrs)
      conv.messages.create!(account: workspace, inbox: inbox, sender: user, message_type: :outgoing, content: 'On it', **attrs)
    end

    it 'is not interrupted while the assignee is Ready' do
      conv = assigned_to(ready!(person))
      customer!(conv)
      expect(notices(conv)).to be_empty
    end

    it 'is not interrupted while the assignee replied just now' do
      agent = person
      conv = assigned_to(agent)
      reply!(conv, agent)
      customer!(conv)
      expect(notices(conv)).to be_empty
    end

    it 'answers an open chat whose assignee is absent (item 4)' do
      agent = person
      conv = assigned_to(agent)
      reply!(conv, agent, created_at: 1.hour.ago)
      customer!(conv)
      expect(notices(conv)).to eq(['Closed EN'])
    end

    it 'leaves a handover to a Ready assignee alone (item 5)' do
      conv = assigned_to(ready!(person))
      expect(Omni::OutOfHoursReplyService.maybe_send!(conv, reason: :handover)).to be(false)
      expect(notices(conv)).to be_empty
    end

    it 'looks at the assignee again on the locked row (item 6)' do
      stale = conversation
      message = customer!(stale)
      stale.messages.where(message_type: :outgoing).delete_all
      Omni::ConversationEvent.where(conversation_id: stale.id).delete_all
      Conversation.find(stale.id).update!(assignee: ready!(person))

      expect(Omni::OutOfHoursReplyService.maybe_send!(stale, message: message)).to be(false)
      expect(notices(stale)).to be_empty
    end
  end

  describe 'a flow answers (finding 3)' do
    def live_flows!(types)
      Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true, out_of_hours_flow_types: types)
    end

    def dispatched!
      stub_request(:post, 'http://omni-flows.test/internal/v1/dispatch')
        .to_return(status: 200, headers: { 'Content-Type' => 'application/json' }, body: { status: 'not_handled' }.to_json)
      conv = conversation
      message = customer!(conv)
      Omni::InboundDispatchJob.perform_now(workspace.id, conv.id)
      expect(Omni::ConversationOwner.decided?(conv, message)).to be(true)
      conv
    end

    before { omni_hours! }

    it 'sends no stock text where a live out-of-hours flow serves the channel' do
      live_flows!(%w[general])
      expect(notices(dispatched!)).to be_empty
    end

    it 'sends it when the only such flow is of another channel, or omni-flows names none' do
      live_flows!(%w[whatsapp])
      expect(notices(dispatched!)).to eq(['Closed EN'])
    end

    def handed_over_by_flow!
      conversation.tap do |conv|
        Omni::ConversationEvent.record!(account: workspace, conversation: conv, event_type: 'bot_handover', summary: 'by a flow',
                                        actor: Omni::FlowActor.for(account: workspace, run_id: '1'))
      end
    end

    it 'answers a menu flow handover at night when no out-of-hours flow serves the channel' do
      live_flows!([])
      expect(notices(handed_over_by_flow!)).to eq(['Closed EN'])
    end

    it 'leaves the handover to a live out-of-hours flow' do
      live_flows!(%w[general])
      expect(notices(handed_over_by_flow!)).to be_empty
    end

    it 'answers a customer who writes on a chat a person already queues (item 3)' do
      live_flows!([])
      conv = conversation
      conv.update!(status: :open)
      message = customer!(conv)
      conv.messages.where(message_type: :outgoing).delete_all
      Omni::ConversationEvent.where(conversation_id: conv.id).delete_all
      allow(Omni::AiChannelRuntime).to receive(:available_to_ai?).and_return(false)

      Omni::InboundDispatcher.dispatch(message)
      Omni::InboundDispatcher.dispatch(message)

      expect(notices(conv)).to eq(['Closed EN'])
    end

    it 'adds no stock text to a released run that already answered' do
      live_flows!([])
      answered, silent = Array.new(2) { conversation }
      [answered, silent].each do |conv|
        message = customer!(conv)
        if conv == answered
          conv.messages.create!(account: workspace, inbox: inbox, sender: Omni::FlowWorkspace.bot_for!(workspace),
                                message_type: :outgoing, content: 'From the flow')
        end
        Omni::DispatchFallback.release(conv, run_id: '9', message_id: message.id, reason: 'failed')
      end
      expect([notices(answered), notices(silent)]).to eq([[], ['Closed EN']])
    end

    it 'takes the list from omni-flows, and an older omni-flows clears it' do
      headers = { 'Authorization' => "Bearer #{Omni::ServiceToken.issue(account_id: workspace.id, audience: 'omni-core',
                                                                        issuer: 'omni-flows', secret: 'review-flows-secret')}" }
      body = { account_id: workspace.id, active: true, handover_timeout_sec: 30 }
      url = '/api/omni/internal/v1/flows/workspace'
      put url, params: body.merge(out_of_hours_flow_types: ['general']), headers: headers, as: :json
      expect(Omni::FlowWorkspace.find_by!(account_id: workspace.id).out_of_hours_flow_types).to eq(['general'])
      put url, params: body.merge(out_of_hours_flow_types: 'general'), headers: headers, as: :json
      expect(response).not_to have_http_status(:ok)
      put url, params: body, headers: headers, as: :json
      expect(Omni::FlowWorkspace.find_by!(account_id: workspace.id).out_of_hours_flow_types).to eq([])
    end
  end

  describe 'one answer to "open now?" for Chatwoot too (finding 4)' do
    let(:legacy_inbox) do
      inbox.update!(working_hours_enabled: true, out_of_office_message: 'Legacy closed')
      WorkingHour.where(inbox_id: inbox.id).find_each { |day| day.update!(closed_all_day: true, open_all_day: false) }
      inbox.reload
    end

    def legacy_texts(conv)
      conv.messages.where(message_type: :template).pluck(:content)
    end

    it 'keeps Chatwoot silent once Omni hours are set' do
      omni_hours!
      conv = conversation(on: legacy_inbox)
      customer!(conv)
      expect(legacy_texts(conv)).to be_empty
      expect(notices(conv)).to eq(['Closed EN'])
    end

    it 'changes nothing while no Omni hours are set, even with an empty legacy text' do
      conv = conversation(on: legacy_inbox)
      customer!(conv)
      expect(legacy_texts(conv)).to eq(['Legacy closed'])
      expect(notices(conv)).to be_empty

      legacy_inbox.update!(out_of_office_message: '')
      other = conversation(on: legacy_inbox)
      customer!(other)
      expect(notices(other)).to be_empty
    end
  end

  describe 'the workgroup whose hours apply (finding 7)' do
    it 'is the one whose routing rule matches, not the first rule of the inbox' do
      omni_hours!
      always = { 'mode' => 'same', 'open' => '00:00', 'close' => '24:00' }
      french, rest = %w[French Rest].map do |name|
        Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: name, priority: 1, member_ids: [] })
      end
      french.update!(work_availability: always)
      Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: french, name: 'fr', enabled: true, position: 1,
                                conditions: { 'locale' => 'fr' })
      Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: rest, name: 'all', enabled: true, position: 2)

      conv = conversation
      expect(Omni::RoutingRule.workgroup_for(conv)).to eq(rest)
      conv.update!(team_id: nil, additional_attributes: { 'visitor_locale' => 'fr' })
      expect(Omni::RoutingRule.workgroup_for(conv)).to eq(french)
    end
  end

  describe 'handover timers outside hours (findings 8 and 9)' do
    let!(:group) do
      Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Timers', priority: 1, member_ids: [] })
    end

    def entry_for(status, deadline: nil)
      group.update!(handover_timeout_sec: 120)
      Omni::QueueEntry.create!(account: workspace, conversation: conversation, workgroup: group, status: status, priority: 1,
                               enqueued_at: 1.hour.ago, assigned_at: (1.hour.ago if status == 'assigned'),
                               handover_deadline_at: deadline)
    end

    it 'starts the wait again while closed, without recording a timeout' do
      omni_hours!
      entry = entry_for('assigned', deadline: 1.minute.ago)

      expect(Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!(now: Time.current)).to eq(0)
      expect(entry.reload.handover_deadline_at).to eq(Time.current + 120.seconds)
      expect(Omni::ConversationEvent.where(event_type: 'handover_timeout', account_id: workspace.id)).to be_empty
    end

    it 'leaves a deadline an agent reply cleared during the sweep' do
      omni_hours!
      entry = entry_for('assigned', deadline: 1.minute.ago)
      # The reply commits between the select and the update.
      allow(Omni::WorkingHours).to receive(:state_at) do
        Omni::QueueEntry.where(id: entry.id).update_all(handover_deadline_at: nil)
        false
      end

      Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!(now: Time.current)

      expect(entry.reload.handover_deadline_at).to be_nil
      expect(Omni::WorkingHours).to have_received(:state_at)
    end

    it 'judges a transfer entry by the Omni hours (finding 10)' do
      omni_hours!
      agent = person
      conv = conversation
      Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: group, name: 'all', enabled: true)

      Omni::InboxTransferService.new(account: workspace, user: person).transfer!(conv, target_type: 'agent', target_id: agent.id)

      expect(Omni::QueueEntry.find_by!(conversation_id: conv.id).operational_at_enqueue).to be(false)
    end

    it 'looks again later instead of announcing the flow timeout while closed' do
      omni_hours!
      Omni::FlowWorkspace.for_account!(workspace.id).update!(active: true, handover_timeout_sec: 300)
      entry = entry_for('queued')

      expect { Omni::FlowHandoverTimeoutJob.perform_now(workspace.id, entry.id) }
        .to have_enqueued_job(Omni::FlowHandoverTimeoutJob).with(workspace.id, entry.id).at(Time.current + 300.seconds)
    end
  end

  describe 'validation (finding 11)' do
    it 'keeps every minute open for 00:00-24:00 and rejects 24:00 as an opening' do
      schedule = Omni::WorkingHours.validate_and_normalize!('mode' => 'same', 'open' => '00:00', 'close' => '24:00')
      omni_hours!(schedule)
      hours = Omni::WorkingHours.new(account: workspace)
      day = Time.utc(2025, 1, 13)
      expect((0...1440).all? { |minute| hours.open_at?(day + minute.minutes) }).to be(true)
      expect { Omni::WorkingHours.validate_and_normalize!('mode' => 'same', 'open' => '24:00', 'close' => '09:00') }
        .to raise_error(Omni::WorkingHours::ValidationError)
    end

    it 'wants exactly the seven days in different mode' do
      expect { Omni::WorkingHours.validate_and_normalize!('mode' => 'different', 'days' => { 'mon' => nil }) }
        .to raise_error(Omni::WorkingHours::ValidationError)
    end

    it 'holds on both clock-change nights in Cairo' do
      days = Omni::WorkingHours::DAYS.index_with { nil }
      windows = { 'thu' => { 'open' => '23:00', 'close' => '24:00' }, 'fri' => { 'open' => '01:00', 'close' => '02:00' } }
      omni_hours!('mode' => 'different', 'days' => days.merge(windows))
      Omni::WorkspaceSetting.find_by!(account_id: workspace.id).update!(timezone: 'Africa/Cairo')
      open = ->(*utc) { Omni::WorkingHours.open_at?(Time.utc(*utc), account: workspace) }

      # 25 April 2025: 00:00 jumps to 01:00.
      expect([open.call(2025, 4, 24, 21, 59), open.call(2025, 4, 24, 22, 0), open.call(2025, 4, 24, 23, 0)])
        .to eq([true, true, false])
      # 30 October 2025: 24:00 goes back to 23:00, so Thursday's last hour happens twice.
      expect([open.call(2025, 10, 30, 19, 59), open.call(2025, 10, 30, 20, 0), open.call(2025, 10, 30, 21, 59),
              open.call(2025, 10, 30, 22, 0)]).to eq([false, true, true, false])
    end
  end

  describe 'language and guards (findings 12, 13, 14)' do
    before { omni_hours! }

    it 'uses the primary tag of the visitor language, and the default for an unknown one' do
      arabic = conversation(additional_attributes: { 'visitor_locale' => 'ar-EG' })
      unknown = conversation(additional_attributes: { 'visitor_locale' => 'zz' })
      [arabic, unknown].each { |conv| customer!(conv) }
      expect([notices(arabic), notices(unknown)]).to eq([['Closed AR'], ['Closed EN']])
    end

    it 'never answers a blocked contact' do
      conv = conversation
      conv.contact.update!(blocked: true)
      customer!(conv)
      expect(notices(conv)).to be_empty
    end

    it 'never answers a comment channel' do
      conv = conversation
      web.update_columns(channel_kind: 'facebook_comments')
      customer!(conv)
      expect(notices(conv)).to be_empty
    end

    it 'never answers an automatic email or a voice call' do
      auto = conversation
      customer!(auto, 'Away', content_type: 'incoming_email', content_attributes: { email: { auto_reply: true } })
      call = conversation
      customer!(call, 'Call', content_type: 'voice_call')
      expect([notices(auto), notices(call)]).to eq([[], []])
    end

    def whatsapp_inbox
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
      allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
      allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
      channel = Channel::Whatsapp.create!(
        account: workspace, phone_number: '+201234500001', provider: 'whatsapp_cloud',
        provider_config: { 'api_key' => 'fake', 'phone_number_id' => '1', 'business_account_id' => '2', 'app_secret' => 's' }
      )
      Inbox.create!(account: workspace, name: 'Review WA', channel: channel)
    end

    # A message stored as it was then, without callbacks, then an AI handover with no text.
    def handed_over_after(wa_inbox, number, content, at)
      conv = conversation(on: wa_inbox, source_id: number)
      Message.insert_all!([{ account_id: workspace.id, inbox_id: wa_inbox.id, conversation_id: conv.id, message_type: 0,
                             content: content, created_at: at, updated_at: at }])
      Omni::ConversationEvent.record!(account: workspace, conversation: conv, event_type: 'bot_handover', summary: 'by AI')
      conv
    end

    it 'respects the real 24 hour window and a stop word at handover' do
      wa = whatsapp_inbox
      old = handed_over_after(wa, '201000000001', 'Hi', 25.hours.ago)
      fresh = handed_over_after(wa, '201000000002', 'Hi', 1.hour.ago)
      stop = handed_over_after(wa, '201000000003', 'STOP', 1.hour.ago)
      expect([old, fresh, stop].map { |conv| notices(conv).size }).to eq([0, 1, 0])
    end
  end

  describe 'the inactivity sweep (finding 17)' do
    it 'does not take the out-of-hours notice for an answer of a person' do
      omni_hours!
      web.update!(inactivity_settings: Omni::ChannelConfig.inactivity_from(
        { 'enabled' => true, 'warning_after_minutes' => 10, 'warning_text' => 'Still there?',
          'close_after_minutes' => 5, 'closing_text' => 'Bye' }, web.inactivity_settings
      ))
      conv = conversation
      customer!(conv)
      expect(notices(conv).size).to eq(1)
      conv.messages.create!(account: workspace, inbox: inbox, sender: Omni::FlowWorkspace.bot_for!(workspace),
                            message_type: :outgoing, content: 'How can I help?')
      travel(11.minutes)
      Omni::InactivitySweep.run

      expect(conv.messages.where(message_type: :template).pluck(:content)).to include('Still there?')
    end
  end

  describe 'logo and business profile (findings 5 and 16)' do
    let(:admin_headers) do
      token = OmniJwtTestHelper.build_token('sub' => 'rev-adm', 'email' => 'rev.adm@demo.local', 'name' => 'Owner',
                                            'omni_roles' => ['omni_admin'])
      headers = { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => workspace.id.to_s }
      get '/api/omni/v1/me', headers: headers
      headers
    end

    def upload!
      file = Tempfile.new(['logo', '.png'])
      file.binmode
      file.write("\x89PNG\r\n\x1a\n".b + ('0' * 32).b)
      file.rewind
      post '/api/omni/v1/business-info/logo',
           params: { file: Rack::Test::UploadedFile.new(file.path, 'image/png', true) }, headers: admin_headers
      response.parsed_body['logo_url']
    end

    it 'serves the current logo to a plain image request and nothing to a bad or replaced token' do
      first = upload!
      expect(Omni::WorkspaceSetting.find_by!(account_id: workspace.id).branding['workspace_logo_url']).to eq(first)

      get first
      expect(response).to have_http_status(:ok)
      expect(response.media_type).to eq('image/png')
      expect(response.headers['Cache-Control']).to include('private')
      expect(response.headers['X-Content-Type-Options']).to eq('nosniff')

      second = upload!
      [first, "#{second}x", '/api/omni/v1/business-info/logo'].each do |url|
        get url
        expect(response).to have_http_status(:not_found)
      end
    end

    it 'refuses wrong types, long values and non-web URLs without an audit row' do
      [{ business_profile: 'x' }, { business_profile: { business_name: ['a'] } },
       { business_profile: { business_name: 'a' * 121 } }, { business_profile: { website: 'javascript:alert(1)' } },
       { work_availability: 'always' }].each do |params|
        put '/api/omni/v1/business-info', params: params, headers: admin_headers, as: :json
        expect(response).to have_http_status(:unprocessable_entity)
      end
      expect(Omni::AuditLog.where(account_id: workspace.id, action: 'workspace.business_info_updated')).to be_empty

      put '/api/omni/v1/business-info', params: { business_profile: { business_name: "Ac\u0000me" } }, headers: admin_headers,
                                        as: :json
      expect(response.parsed_body['business_profile']).to include('business_name' => 'Acme',
                                                                  'contact_email' => 'rev.adm@demo.local')
    end

    it 'keeps the override when the body says nothing about hours' do
      group = Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Keep', priority: 1, member_ids: [] })
      group.update!(work_availability: nine_to_five)
      put "/api/omni/v1/workgroups/#{group.id}/hours", params: {}, headers: admin_headers, as: :json
      expect(response).to have_http_status(:unprocessable_entity)
      expect(group.reload.work_availability).to eq(nine_to_five)
    end
  end
  describe 'only old inbox hours, no Omni hours (items 2 and 8)' do
    let!(:group) do
      Omni::WorkgroupManager.new(account: workspace).create!(attrs: { name: 'Legacy', priority: 1, member_ids: [] })
    end

    before do
      inbox.update!(working_hours_enabled: true, out_of_office_message: 'Old text', timezone: 'UTC')
    end

    it 'records no operational flag, holds no timer and sends no Omni text' do
      Omni::RoutingRule.create!(account: workspace, inbox: inbox, workgroup: group, name: 'all', enabled: true)
      conv = conversation
      Omni::RoutingEngine.new(account: workspace).route_conversation!(conv)
      customer!(conv)

      expect(Omni::QueueEntry.find_by!(conversation_id: conv.id).operational_at_enqueue).to be_nil
      expect(notices(conv)).to be_empty
    end

    it 'times a handover out as before' do
      conv = conversation
      entry = Omni::QueueEntry.create!(account: workspace, conversation: conv, workgroup: group, status: 'assigned', priority: 1,
                                       enqueued_at: 1.hour.ago, assigned_at: 1.hour.ago, handover_deadline_at: 1.minute.ago)

      expect(Omni::RoutingEngine.new(account: workspace).sweep_handover_timeouts!(now: Time.current)).to eq(1)
      expect(entry.reload.handover_deadline_at).to be_nil
    end

    it 'writes no resolved event without a flow, and keeps the once-a-day flow event' do
      conv = conversation
      conv.update!(status: :resolved)
      expect(Omni::ConversationEvent.where(conversation_id: conv.id, event_type: 'resolved')).to be_empty

      allow(conv.inbox).to receive(:out_of_office?).and_return(true)
      allow(Omni::FlowEvents).to receive(:emit)
      Omni::ConversationEvent.record!(account: workspace, conversation: conv, event_type: 'resolved', summary: 'Resolved')
      Omni::FlowEvents.out_of_hours(conv)

      expect(Omni::FlowEvents).to have_received(:emit)
        .with(conv, 'out_of_working_hours', event_id: "out_of_working_hours:#{conv.id}:2025-01-12")
    end
  end
end
