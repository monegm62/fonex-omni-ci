# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Omni campaign reply event and conversation tag (S5.3)' do
  let!(:account) { Account.create!(name: 'Reply Tag WS') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  let!(:cfg) do
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: '+201200009101', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-rt-1',
                         'business_account_id' => 'waba-rt-1', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: 'WA RT', channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'rt_1', brand_label: 'rt_1')
  end
  let!(:agent) do
    u = User.create!(name: 'RT Agent', email: 'rt.agent@demo.local', password: 'Password123!', display_name: 'RT Agent')
    AccountUser.create!(account: account, user: u, role: :agent)
    Omni::WorkspaceMembership.create!(account: account, user: u, role: 'agent')
    u
  end

  def create_campaign(name: 'Tag Camp')
    Omni::Campaign.create!(
      account: account, channel_config: cfg, inbox: cfg.inbox,
      name: name, template_name: 'tag_tpl', template_language: 'en_US',
      template_category: 'MARKETING', parameter_format: 'positional',
      template_snapshot: {
        'name' => 'tag_tpl', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
        'components' => [{ 'type' => 'BODY', 'text' => 'Offer {{1}}' }]
      },
      idempotency_key: SecureRandom.uuid, status: 'completed'
    )
  end

  def create_recipient(campaign, phone: '+201200009001', wamid: 'wamid.rt.1', sent_at: 1.hour.ago)
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: phone,
      phone_hmac: Omni::PhoneHmac.for_phone(phone), wamid: wamid,
      status: 'delivered', sent_at: sent_at, delivered_at: sent_at + 5.seconds, variables: ['10%']
    )
  end

  def receive_whatsapp(text:, context_id: nil, msg_id: "wamid.in.#{SecureRandom.hex(6)}")
    msg = { from: '201200009001', id: msg_id, type: 'text', timestamp: Time.current.to_i.to_s, text: { body: text } }
    msg[:context] = { id: context_id } if context_id
    payload = {
      entry: [{ changes: [{ field: 'messages', value: {
        contacts: [{ wa_id: '201200009001', profile: { name: 'Demo Tag' } }],
        messages: [msg]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: cfg.inbox, params: payload).perform
    Message.find_by(source_id: msg_id)
  end

  it 'records one campaign_reply event and sets custom_attributes.campaign_id while preserving existing attributes' do
    camp = create_campaign
    rec = create_recipient(camp, wamid: 'wamid.rt.once')
    contact = Contact.create!(account: account, name: 'Tag Buyer', phone_number: '+201200009001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg.inbox, source_id: '201200009001')
    conv = Conversation.create!(account: account, inbox: cfg.inbox, contact: contact, contact_inbox: ci,
                                status: :open, assignee: agent,
                                custom_attributes: { 'vip_tier' => 'gold', 'source_note' => 'existing' })

    # Same webhook twice produces one message, one campaign_reply event, and keeps existing attributes.
    2.times { receive_whatsapp(text: 'Tell me more', context_id: 'wamid.rt.once', msg_id: 'wamid.in.rtdup') }

    events = Omni::ConversationEvent.for_conversation(account.id, conv.id).where(event_type: 'campaign_reply')
    expect(events.count).to eq(1)
    expect(events.first.metadata).to include('campaign_id' => camp.id, 'recipient_id' => rec.id)
    expect(Message.where(source_id: 'wamid.rt.once').count).to eq(1)
    expect(conv.reload.custom_attributes).to eq(
      'vip_tier' => 'gold', 'source_note' => 'existing', 'campaign_id' => camp.id
    )
    expect(conv.status).to eq('open')
    expect(conv.assignee_id).to eq(agent.id)
  end

  it 'records both campaign_opt_out and campaign_reply events when the reply is a stop keyword' do
    camp = create_campaign(name: 'Stop Event Camp')
    create_recipient(camp, wamid: 'wamid.rt.stop')

    msg = receive_whatsapp(text: 'STOP', context_id: 'wamid.rt.stop', msg_id: 'wamid.in.rtstop')

    types = Omni::ConversationEvent.for_conversation(account.id, msg.conversation_id).pluck(:event_type)
    expect(types).to include('campaign_opt_out', 'campaign_reply')
    expect(msg.conversation.reload.custom_attributes['campaign_id']).to eq(camp.id)
  end
end
