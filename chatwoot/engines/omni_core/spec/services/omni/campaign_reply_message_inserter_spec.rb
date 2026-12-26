# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignReplyMessageInserter, type: :request do
  let!(:account) { Account.create!(name: 'Reply Msg WS') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:cfg) do
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200008101', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-rm-1',
                         'business_account_id' => 'waba-rm-1', 'app_secret' => 'sec',
                         'webhook_verify_token' => 'verify' }
    )
    ch.update_columns(phone_number_health: { 'quality_rating' => 'GREEN', 'messaging_limit_tier' => 'TIER_1K',
                                             'business_portfolio_id' => 'port-rm-1' },
                      phone_number_health_checked_at: Time.current)
    inbox = Inbox.create!(account: account, name: 'WA RM', channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'rm_1', brand_label: 'rm_1')
  end
  let!(:agent) do
    u = User.create!(name: 'Agent One', email: 'rm.agent@demo.local', password: 'Password123!', display_name: 'Agent One')
    AccountUser.create!(account: account, user: u, role: :agent)
    Omni::WorkspaceMembership.create!(account: account, user: u, role: 'agent')
    u
  end

  def create_campaign(parameter_format: 'positional', body: 'Hello {{1}}, order {{2}} is ready.', header_text: nil, static_params: {})
    components = []
    components << { 'type' => 'HEADER', 'format' => 'TEXT', 'text' => header_text } if header_text
    components << { 'type' => 'BODY', 'text' => body }
    Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox,
      name: 'Insert Camp', template_name: 'order_ready', template_language: 'en_US',
      template_category: 'MARKETING', parameter_format: parameter_format,
      static_params: static_params,
      template_snapshot: {
        'name' => 'order_ready', 'language' => 'en_US', 'category' => 'MARKETING',
        'status' => 'APPROVED', 'parameter_format' => parameter_format, 'components' => components
      },
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
  end

  def create_recipient(campaign, phone: '+201200008001', wamid: 'wamid.camp.1', sent_at: 2.hours.ago.change(usec: 0), variables: %w[Sam 42])
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: phone,
      phone_hmac: Omni::PhoneHmac.for_phone(phone), wamid: wamid,
      status: 'delivered', sent_at: sent_at, delivered_at: sent_at + 10.seconds, variables: variables
    )
  end

  def receive_whatsapp(from: '201200008001', text: 'Thanks!', context_id: nil, msg_id: 'wamid.in.rm1')
    msg = { from: from, id: msg_id, type: 'text', timestamp: Time.current.to_i.to_s, text: { body: text } }
    msg[:context] = { id: context_id } if context_id
    payload = {
      entry: [{ changes: [{ field: 'messages', value: {
        contacts: [{ wa_id: from, profile: { name: 'Demo Buyer' } }],
        messages: [msg]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: cfg.inbox, params: payload).perform
    Message.find_by(source_id: msg_id)
  end

  it 'inserts the rendered campaign template message without callbacks, Meta resend, flows, AI, or notifications' do
    camp = create_campaign(header_text: 'Update {{1}}', static_params: { 'header_text' => 'Now' })
    sent_at = 3.hours.ago.change(usec: 0)
    create_recipient(camp, wamid: 'wamid.camp.render', sent_at: sent_at, variables: %w[Nadia A100])
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear
    expect(Omni::InboundDispatcher).to receive(:request!).once.and_call_original
    hook_source_ids = []
    allow_any_instance_of(MessageTemplates::HookExecutionService).to receive(:perform) do |svc|
      hook_source_ids << svc.instance_variable_get(:@message).source_id
    end

    reply = receive_whatsapp(text: 'Got it', context_id: 'wamid.camp.render', msg_id: 'wamid.in.render')
    inserted = Message.find_by(source_id: 'wamid.camp.render')

    expect(inserted).to be_present
    expect(hook_source_ids).not_to include('wamid.camp.render')
    expect(inserted.message_type).to eq('template')
    expect(inserted.conversation_id).to eq(reply.conversation_id)
    expect(inserted.created_at.to_i).to eq(sent_at.to_i)
    expect(inserted.content).to eq("Update Now\n\nHello Nadia, order A100 is ready.")
    expect(inserted.content_attributes['campaign_id']).to eq(camp.id)
    expect(reply.reload.content_attributes['in_reply_to']).to eq(inserted.id)
    expect(reply.content_attributes['in_reply_to_external_id']).to eq('wamid.camp.render')

    # Verify the SQL expression used by budget and messaging-limit sees campaign_id cleanly.
    seen_id = ActiveRecord::Base.connection.select_value(
      "SELECT NULLIF(messages.content_attributes #>> '{}', '')::jsonb ->> 'campaign_id' FROM public.messages WHERE id = #{inserted.id}"
    )
    expect(seen_id).to eq(camp.id.to_s)
    send_reply_args = ActiveJob::Base.queue_adapter.enqueued_jobs
                                     .select { |j| j['job_class'] == 'SendReplyJob' }
                                     .map { |j| j['arguments'] }
    expect(send_reply_args).not_to include([inserted.id])
    expect(Notification.where(primary_actor: inserted)).to be_empty
    expect(ReportingEvent.where(conversation_id: reply.conversation_id)).to be_empty
  end

  it 'keeps named template substitution working and inserts raw template text after retention purges variables' do
    named_camp = create_campaign(parameter_format: 'named', body: 'Hi {{customer_name}}, code {{order_code}}')
    create_recipient(named_camp, wamid: 'wamid.camp.named', variables: %w[Tariq Z9])
    receive_whatsapp(text: 'Hello', context_id: 'wamid.camp.named', msg_id: 'wamid.in.named')
    expect(Message.find_by(source_id: 'wamid.camp.named')&.content).to eq('Hi Tariq, code Z9')

    purged_camp = create_campaign(body: 'Hello {{1}}, special offer for {{2}}.')
    purged_rec = create_recipient(purged_camp, phone: '+201200008002', wamid: 'wamid.camp.purged', variables: %w[SecretVal 123])
    purged_rec.update_columns(encrypted_variables: nil, phone_e164: nil)
    receive_whatsapp(from: '201200008002', text: 'Tell me more', context_id: 'wamid.camp.purged', msg_id: 'wamid.in.purged')
    purged_msg = Message.find_by(source_id: 'wamid.camp.purged')
    expect(purged_msg&.content).to eq('Hello {{1}}, special offer for {{2}}.')
    expect(purged_msg.content).not_to include('SecretVal')
  end

  def provision_admin_headers(user)
    sub = "sub-rm-#{user.id}"
    token = OmniJwtTestHelper.build_token('sub' => sub, 'email' => user.email, 'name' => user.name,
                                          'omni_roles' => ['omni_admin'])
    Omni::OidcIdentity.find_or_create_by!(issuer: 'http://localhost:8088/auth/realms/fonex-omni', subject: sub) do |id|
      id.user = user
      id.omni_role = 'admin'
      id.last_synced_at = Time.current
    end
    AccountUser.find_or_create_by!(account: account, user: user) { |au| au.role = :administrator }
    Omni::WorkspaceMembership.find_or_create_by!(account: account, user: user) { |m| m.role = 'admin' }
    { 'Authorization' => "Bearer #{token}", 'X-Omni-Workspace-Id' => account.id.to_s }
  end

  it 'inserts only one campaign message when the same webhook arrives twice' do
    camp = create_campaign
    create_recipient(camp, wamid: 'wamid.camp.dup')

    2.times { receive_whatsapp(text: 'Duplicate', context_id: 'wamid.camp.dup', msg_id: 'wamid.in.dup') }

    expect(Message.where(source_id: 'wamid.camp.dup').count).to eq(1)
    expect(Message.where(source_id: 'wamid.in.dup').count).to eq(1)
  end

  it 'keeps the assigned agent on an open conversation and places the campaign message at its real sent_at' do
    camp = create_campaign
    sent_at = 4.hours.ago.change(usec: 0)
    create_recipient(camp, wamid: 'wamid.camp.open', sent_at: sent_at, variables: %w[Omar 77])

    contact = Contact.create!(account: account, name: 'Open Demo', phone_number: '+201200008001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200008001')
    conv = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                status: :open, assignee: agent, first_reply_created_at: 30.minutes.ago)
    agent_msg = conv.messages.create!(account: account, inbox: cfg.inbox, sender: agent,
                                      message_type: :outgoing, content: 'Agent prior reply', created_at: 30.minutes.ago)

    reply = receive_whatsapp(text: 'Following up', msg_id: 'wamid.in.open')

    expect(conv.reload.status).to eq('open')
    expect(conv.assignee_id).to eq(agent.id)
    expect(reply.conversation_id).to eq(conv.id)
    ordered_ids = conv.messages.reorder(created_at: :asc, id: :asc).pluck(:id)
    expect(ordered_ids.first).to eq(Message.find_by!(source_id: 'wamid.camp.open').id)
    expect(ordered_ids.index(agent_msg.id).positive?).to be(true)
  end

  it 'never reopens or reassigns a resolved conversation when inserting the campaign message directly' do
    camp = create_campaign
    rec = create_recipient(camp, wamid: 'wamid.camp.res')
    contact = Contact.create!(account: account, name: 'Resolved Demo', phone_number: '+201200008001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200008001')
    conv = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                status: :resolved, assignee: agent)
    fake_in = conv.messages.build(account: account, inbox: cfg.inbox, sender: contact, message_type: :incoming,
                                  content: 'Hi', created_at: Time.current)
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear

    described_class.new(message: fake_in, recipient: rec).insert!

    expect(conv.reload.status).to eq('resolved')
    expect(conv.assignee_id).to eq(agent.id)
    expect(ActiveJob::Base.queue_adapter.enqueued_jobs).to be_empty
  end

  it 'leaves Phase 6 report figures, messages_fts, and 24h template budget identical before and after insertion' do
    camp = create_campaign
    sent_at = 2.hours.ago.change(usec: 0)
    rec = create_recipient(camp, wamid: 'wamid.camp.p6', sent_at: sent_at)
    contact = Contact.create!(account: account, name: 'P6 Demo', phone_number: '+201200008001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200008001')
    conv = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                status: :open, assignee: agent, created_at: 3.hours.ago)
    conv.messages.create!(account: account, inbox: cfg.inbox, sender: agent, message_type: :outgoing,
                          content: 'Agent reply', created_at: 1.hour.ago)
    inbound = conv.messages.build(account: account, inbox: cfg.inbox, sender: contact, message_type: :incoming,
                                  content: 'Customer reply', created_at: 10.minutes.ago)
    scope = Omni::Reports::ScopeContext.new(account: account, user: agent, role: 'admin')
    range = { from: 1.day.ago.to_date.iso8601, to: Date.current.iso8601 }

    before_hist = Omni::Reports::HistoricalPerformanceService.new(scope: scope).call(range)
    before_fts = ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM analytics.messages_fts WHERE conversation_id = #{conv.id}"
    ).to_i
    before_limit = Omni::WhatsappMessagingLimitService.new(account: account, channel_config: cfg).call[:template_sent_24h]
    before_budget = Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: cfg).used

    inserted = described_class.new(message: inbound, recipient: rec).insert!

    expect(inserted).to be_present
    after_hist = Omni::Reports::HistoricalPerformanceService.new(scope: scope).call(range)
    after_fts = ActiveRecord::Base.connection.select_value(
      "SELECT COUNT(*) FROM analytics.messages_fts WHERE conversation_id = #{conv.id}"
    ).to_i
    after_limit = Omni::WhatsappMessagingLimitService.new(account: account, channel_config: cfg).call[:template_sent_24h]
    after_budget = Omni::CampaignPortfolioBudget.for_channel(account_id: account.id, channel_config: cfg).used

    expect(after_hist).to eq(before_hist)
    expect(after_fts).to eq(before_fts)
    expect(after_limit).to eq(before_limit)
    expect(after_budget).to eq(before_budget)
  end

  it 'broadcasts the inserted message to inbox members only, without dispatcher, listeners, flow, AI, or notification' do
    admin = User.create!(name: 'RM Admin', email: 'rm.admin@demo.local', password: 'Password123!', display_name: 'RM Admin')
    AccountUser.create!(account: account, user: admin, role: :administrator)
    Omni::WorkspaceMembership.create!(account: account, user: admin, role: 'admin')
    InboxMember.create!(inbox: cfg.inbox, user: agent)
    outsider = User.create!(name: 'Outsider', email: 'rm.out@demo.local', password: 'Password123!', display_name: 'Outsider')
    other_inbox = Inbox.create!(account: account, name: 'Other Web', channel: Channel::WebWidget.create!(account: account, website_url: 'https://other-rm.example.test'))
    InboxMember.create!(inbox: other_inbox, user: outsider)

    camp = create_campaign
    rec = create_recipient(camp, wamid: 'wamid.camp.cable')
    contact = Contact.create!(account: account, name: 'Cable User', phone_number: '+201200008001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200008001')
    conv = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                status: :open, assignee: agent)
    inbound = conv.messages.build(account: account, inbox: cfg.inbox, sender: contact, message_type: :incoming,
                                  content: 'Checking', created_at: Time.current)
    ActiveJob::Base.queue_adapter.enqueued_jobs.clear
    expect(Rails.configuration.dispatcher).not_to receive(:dispatch)
    expect(Omni::InboundDispatcher).not_to receive(:request!)
    expect_any_instance_of(MessageTemplates::HookExecutionService).not_to receive(:perform)

    inserter = described_class.new(message: inbound, recipient: rec)
    inserted = inserter.insert!
    inserter.broadcast!(inserted)

    jobs = ActiveJob::Base.queue_adapter.enqueued_jobs
    expect(jobs.map { |j| j['job_class'] }).to eq(['ActionCableBroadcastJob'])
    tokens, event_name, payload = jobs.first['arguments']
    expect(event_name).to eq('message.created')
    expect(tokens).to include(agent.pubsub_token, admin.pubsub_token)
    expect(tokens).not_to include(outsider.pubsub_token, ci.pubsub_token)
    expect(payload['id']).to eq(inserted.id)
    expect(payload['message_type']).to eq(Message.message_types[:template])
    expect(Notification.where(primary_actor: inserted)).to be_empty

    # Performing the enqueued job delivers strictly to the permitted member tokens.
    broadcast_targets = []
    allow(ActionCable.server).to receive(:broadcast) { |token, body| broadcast_targets << [token, JSON.parse(body)['event']] }
    ActionCableBroadcastJob.perform_now(*jobs.first['arguments'])
    expect(broadcast_targets.map(&:first)).to match_array(tokens)
    expect(broadcast_targets.map(&:last).uniq).to eq(['message.created'])
  end

  it 'returns the inserted campaign message from the Inbox API with real sent_at, content, and normal content_attributes shape' do
    admin = User.create!(name: 'RM API Admin', email: 'rm.api@demo.local', password: 'Password123!', display_name: 'RM API Admin')
    headers = provision_admin_headers(admin)
    camp = create_campaign
    sent_at = 3.hours.ago.change(usec: 0)
    create_recipient(camp, wamid: 'wamid.camp.api', sent_at: sent_at, variables: %w[Lina 55])

    reply = receive_whatsapp(text: 'Got my order link', context_id: 'wamid.camp.api', msg_id: 'wamid.in.api')
    get "/api/omni/v1/inbox/conversations/#{reply.conversation_id}", headers: headers

    expect(response).to have_http_status(:ok)
    messages = response.parsed_body['messages']
    camp_msg = messages.find { |m| m['message_type'] == 'template' }
    normal_msg = messages.find { |m| m['message_type'] == 'incoming' }

    expect(camp_msg).to be_present
    expect(camp_msg['content']).to eq('Hello Lina, order 55 is ready.')
    expect(camp_msg['mode']).to eq('template')
    expect(Time.iso8601(camp_msg['created_at']).to_i).to eq(sent_at.to_i)
    expect(camp_msg['content_attributes']).to be_a(Hash)
    expect(camp_msg['content_attributes']).to eq('campaign_id' => camp.id)
    expect(camp_msg.keys.sort).to eq(normal_msg.keys.sort)
  end

  # The real MessageTemplates::HookExecutionService runs here: nothing about it is stubbed.
  it 'still sends the greeting after the campaign message is copied in' do
    cfg.inbox.update!(greeting_enabled: true, greeting_message: 'Welcome to the demo shop')
    create_recipient(create_campaign, wamid: 'wamid.camp.greet', sent_at: Time.current.change(usec: 0))

    reply = receive_whatsapp(text: 'Hi', context_id: 'wamid.camp.greet', msg_id: 'wamid.in.greet')

    expect(reply.conversation.messages.template.map(&:content)).to include('Welcome to the demo shop')
  end

  it 'still sends the out-of-office message after a campaign message sent today' do
    cfg.inbox.update!(working_hours_enabled: true, out_of_office_message: 'We are closed now')
    cfg.inbox.working_hours.each { |hour| hour.update!(closed_all_day: true, open_all_day: false) }
    create_recipient(create_campaign, wamid: 'wamid.camp.ooo', sent_at: Time.current.change(usec: 0))

    reply = receive_whatsapp(text: 'Hi', context_id: 'wamid.camp.ooo', msg_id: 'wamid.in.ooo')

    expect(reply.conversation.messages.template.map(&:content)).to include('We are closed now')
  end

  it 'copies the recipient status, so a later read webhook changes nothing' do
    rec = create_recipient(create_campaign, wamid: 'wamid.camp.read')
    rec.update_columns(status: 'read')
    receive_whatsapp(text: 'Hi', context_id: 'wamid.camp.read', msg_id: 'wamid.in.read')
    expect(Message.find_by!(source_id: 'wamid.camp.read').status).to eq('read')

    create_recipient(create_campaign, phone: '+201200008003', wamid: 'wamid.camp.held').update_columns(status: 'held')
    receive_whatsapp(from: '201200008003', text: 'Hi', context_id: 'wamid.camp.held', msg_id: 'wamid.in.held')
    expect(Message.find_by!(source_id: 'wamid.camp.held').status).to eq('sent')
  end
end
