# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni campaign reply dispatch order and end-to-end flow (S5.4)' do
  let!(:account) { Account.create!(name: 'Reply Order WS') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:channel) do
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200009501', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-ord-1',
                         'business_account_id' => 'waba-ord-1', 'app_secret' => 'sec' }
    )
    ch.update_columns(phone_number_health: {
                        'quality_rating' => 'GREEN', 'messaging_limit_tier' => 'TIER_1K',
                        'business_portfolio_id' => 'port-ord-1'
                      }, phone_number_health_checked_at: Time.current)
    ch
  end
  let!(:inbox) { Inbox.create!(account: account, name: 'WA Order', channel: channel) }
  let!(:cfg) do
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud',
                                tag: 'ord_1', brand_label: 'ord_1', connection_status: 'connected')
  end
  let!(:workgroup) do
    Omni::Workgroup.create!(account: account, name: 'Campaign Sales WG', priority: 5)
  end
  let!(:routing_rule) do
    Omni::RoutingRule.create!(account: account, inbox: inbox, workgroup: workgroup, name: 'Route WA Order', enabled: true)
  end

  def create_campaign(name: 'Order Camp')
    channel.update_columns(message_templates: [
                             { 'name' => 'promo_e2e', 'language' => 'en_US', 'category' => 'MARKETING',
                               'status' => 'APPROVED', 'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}, flash sale!' }] }
                           ])
    Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: inbox,
      name: name, template_name: 'promo_e2e', template_language: 'en_US',
      template_category: 'MARKETING', parameter_format: 'positional',
      template_snapshot: {
        'name' => 'promo_e2e', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
        'components' => [{ 'type' => 'BODY', 'text' => 'Hi {{1}}, flash sale!' }]
      },
      idempotency_key: SecureRandom.uuid, status: 'running'
    )
  end

  def create_recipient(campaign, phone: '+201200009555', status: 'pending', wamid: nil, sent_at: nil, variables: ['Amira'])
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: phone,
      phone_hmac: Omni::PhoneHmac.for_phone(phone), status: status, wamid: wamid,
      sent_at: sent_at, variables: variables
    )
  end

  def webhook_status(wamid, status_name, timestamp)
    payload = {
      entry: [{ changes: [{ field: 'messages', value: {
        statuses: [{ id: wamid, status: status_name, timestamp: timestamp.to_i.to_s }]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: payload).perform
  end

  def webhook_reply(from: '201200009555', text: 'Yes please!', context_id: nil, msg_id: "wamid.in.#{SecureRandom.hex(6)}")
    msg = { from: from, id: msg_id, type: 'text', timestamp: Time.current.to_i.to_s, text: { body: text } }
    msg[:context] = { id: context_id } if context_id
    payload = {
      entry: [{ changes: [{ field: 'messages', value: {
        contacts: [{ wa_id: from, profile: { name: 'Amira Demo' } }],
        messages: [msg]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: payload).perform
    Message.find_by(source_id: msg_id)
  end

  it 'runs attribution once without blocking or doubling InboundDispatcher even when attribution raises' do
    Omni::FlowWorkspace.create!(account: account, active: true)
    allow(Omni::AiChannelRuntime).to receive(:available_to_ai?).and_return(true)
    allow(Omni::CampaignReplyAttributionService).to receive(:handle!).and_raise(RuntimeError, 'transient boom')

    ActiveJob::Base.queue_adapter.enqueued_jobs.clear
    expect(Omni::InboundDispatcher).to receive(:request!).once.and_call_original

    msg = webhook_reply(text: 'Hello flow', msg_id: 'wamid.in.flow1')

    expect(msg).to be_persisted
    job_classes = ActiveJob::Base.queue_adapter.enqueued_jobs.map { |j| j['job_class'] }
    expect(job_classes.count('Omni::InboundDispatchJob')).to eq(1)
    expect(job_classes.count('Omni::CampaignReplyRetryJob')).to eq(1)
  end

  it 'includes the inserted campaign message before the first customer reply in AiReplyRunner even with a higher id' do
    camp = create_campaign(name: 'AI Context Camp')
    sent_at = 2.hours.ago.change(usec: 0)
    create_recipient(camp, status: 'delivered', wamid: 'wamid.ai.ctx', sent_at: sent_at, variables: ['Kareem'])
    allow(Omni::AiChannelRuntime).to receive(:available_to_ai?).and_return(true)
    allow(Omni::AiChannelRuntime).to receive(:assignment_for).and_return({ 'agent_id' => 42, 'agent_name' => 'Bot' })

    captured_payload = nil
    fake_client = instance_double(Omni::AiServiceClient)
    allow(fake_client).to receive(:reply) do |args|
      captured_payload = args[:payload]
      { 'status' => 'reply', 'run_id' => 'run-1', 'reply' => { 'content' => 'Sure, happy to help!' } }
    end

    # The order that matters: the campaign text is already stored when the AI run is requested.
    stored_at_dispatch = nil
    allow(Omni::InboundDispatcher).to receive(:request!).and_wrap_original do |original, message|
      stored_at_dispatch = Message.exists?(source_id: 'wamid.ai.ctx')
      original.call(message)
    end

    reply = webhook_reply(text: 'What is the discount?', context_id: 'wamid.ai.ctx', msg_id: 'wamid.in.aictx')
    expect(stored_at_dispatch).to be(true)
    inserted = Message.find_by!(source_id: 'wamid.ai.ctx')
    expect(inserted.id).to be > reply.id

    Omni::AiReplyRunner.new(account: account, conversation: reply.conversation, client: fake_client).run

    sent_messages = captured_payload[:messages]
    expect(sent_messages.map { |m| m[:id] }).to eq([inserted.id, reply.id])
    expect(sent_messages.first).to include(role: 'agent', content: 'Hi Kareem, flash sale!')
    expect(sent_messages.last).to include(role: 'customer', content: 'What is the discount?')

    ai_reply = reply.conversation.messages.where(sender_type: 'AgentBot').last
    expect(ai_reply.content_attributes['omni_ai_read_up_to']).to eq(reply.id)
  end

  it 'sends via WebMock, receives delivered and read webhooks, attributes the reply, and routes to the workgroup' do
    camp = create_campaign(name: 'E2E Camp')
    rec = create_recipient(camp, status: 'pending', variables: ['Mona'])
    Omni::MarketingConsent.create!(account: account, phone_hmac: rec.phone_hmac, category: 'MARKETING',
                                   source: 'web_form', given_at: 1.day.ago)
    stub_request(:post, %r{https://graph\.facebook\.com/.*/pn-ord-1/messages})
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                 body: { messaging_product: 'whatsapp', messages: [{ id: 'wamid.e2e.1' }] }.to_json)

    Omni::CampaignDispatcher.new(camp.id).call
    expect(rec.reload).to have_attributes(status: 'sent', wamid: 'wamid.e2e.1')

    t_del = Time.current.change(usec: 0)
    webhook_status('wamid.e2e.1', 'delivered', t_del)
    expect(rec.reload.status).to eq('delivered')

    webhook_status('wamid.e2e.1', 'read', t_del + 15.seconds)
    expect(rec.reload.status).to eq('read')

    reply = webhook_reply(text: 'I want to buy!', context_id: 'wamid.e2e.1', msg_id: 'wamid.in.e2e')

    expect(rec.reload.replied_at).to eq(reply.created_at)
    expect(rec.conversation_id).to eq(reply.conversation_id)
    expect(Message.find_by(source_id: 'wamid.e2e.1')&.content).to eq('Hi Mona, flash sale!')
    expect(reply.conversation.reload.custom_attributes['campaign_id']).to eq(camp.id)
    expect(Omni::ConversationEvent.for_conversation(account.id, reply.conversation_id)
                                  .where(event_type: 'campaign_reply').count).to eq(1)
    expect(Omni::QueueEntry.for_account(account.id).where(conversation_id: reply.conversation_id,
                                                          workgroup_id: workgroup.id)).to exist
  end
end
