# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignReplyAttributionService do
  let!(:account_a) { Account.create!(name: 'Reply Attr WS A') }
  let!(:account_b) { Account.create!(name: 'Reply Attr WS B') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def create_wa_config(account, phone:, pn_id:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => "waba-#{tag}",
                         'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  def create_campaign(cfg, name:, status: 'completed', body: 'Hello {{1}}, check our offer.')
    Omni::Campaign.create!(
      account: cfg.account, channel_config: cfg, inbox: cfg.inbox,
      name: name, template_name: 'promo_offer', template_language: 'en_US',
      template_category: 'MARKETING', parameter_format: 'positional',
      template_snapshot: {
        'name' => 'promo_offer', 'language' => 'en_US', 'category' => 'MARKETING', 'status' => 'APPROVED',
        'components' => [{ 'type' => 'BODY', 'text' => body }]
      },
      idempotency_key: SecureRandom.uuid, status: status
    )
  end

  def create_recipient(campaign, phone: '+201200007001', bsuid: nil, wamid: nil, status: 'delivered', sent_at: 2.hours.ago,
                       variables: ['Sam'])
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: campaign.account,
      phone_e164: phone,
      phone_hmac: phone ? Omni::PhoneHmac.for_phone(phone) : nil,
      bsuid_hmac: bsuid ? Omni::PhoneHmac.for_bsuid(bsuid) : nil,
      wamid: wamid, status: status, sent_at: sent_at,
      delivered_at: status == 'delivered' ? sent_at + 10.seconds : nil,
      variables: variables
    )
  end

  def receive_whatsapp(inbox:, from: '201200007001', text: 'Interested!', context_id: nil, msg_id: "wamid.in.#{SecureRandom.hex(6)}",
                       timestamp: Time.current.to_i)
    msg = { from: from, id: msg_id, type: 'text', timestamp: timestamp.to_s, text: { body: text } }
    msg[:context] = { id: context_id } if context_id
    payload = {
      entry: [{ changes: [{ field: 'messages', value: {
        contacts: [{ wa_id: from, profile: { name: 'Demo Customer' } }],
        messages: [msg]
      } }] }]
    }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: inbox, params: payload).perform
    Message.find_by(source_id: msg_id)
  end

  let!(:cfg_a1) { create_wa_config(account_a, phone: '+201200007101', pn_id: 'pn-ra-a1', tag: 'ra_a1') }
  let!(:cfg_a2) { create_wa_config(account_a, phone: '+201200007102', pn_id: 'pn-ra-a2', tag: 'ra_a2') }
  let!(:cfg_b1) { create_wa_config(account_b, phone: '+201200007201', pn_id: 'pn-ra-b1', tag: 'ra_b1') }

  it 'attributes a reply with context.id even after 72 h, and does not attribute without context.id after 72 h' do
    camp = create_campaign(cfg_a1, name: 'Old Camp')
    old_rec = create_recipient(camp, wamid: 'wamid.old.1', sent_at: 96.hours.ago)

    # Without context.id, older than 72 h must NOT be attributed.
    receive_whatsapp(inbox: cfg_a1.inbox, text: 'Hi there', msg_id: 'wamid.in.noctx')
    expect(old_rec.reload.replied_at).to be_nil
    expect(old_rec.conversation_id).to be_nil

    # With context.id, even older than 72 h MUST be attributed (and context.id must survive InReplyToMessageBuilder).
    reply_msg = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Yes, tell me more', context_id: 'wamid.old.1', msg_id: 'wamid.in.ctx')
    expect(old_rec.reload.replied_at).to eq(reply_msg.created_at)
    expect(old_rec.conversation_id).to eq(reply_msg.conversation_id)
  end

  it 'attributes replies from two campaigns to the right one by context.id or latest sent_at' do
    camp1 = create_campaign(cfg_a1, name: 'First Camp')
    camp2 = create_campaign(cfg_a1, name: 'Second Camp')
    rec1 = create_recipient(camp1, wamid: 'wamid.c1.1', sent_at: 10.hours.ago)
    rec2 = create_recipient(camp2, wamid: 'wamid.c2.1', sent_at: 2.hours.ago)

    # Explicit quote reply to Campaign 1 hits Campaign 1, leaving Campaign 2 unreplied.
    msg1 = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Question on first', context_id: 'wamid.c1.1', msg_id: 'wamid.in.q1')
    expect(rec1.reload.replied_at).to eq(msg1.created_at)
    expect(rec2.reload.replied_at).to be_nil

    # Plain reply with no context.id picks the latest sent recipient (Campaign 2).
    msg2 = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Question on latest', msg_id: 'wamid.in.q2')
    expect(rec2.reload.replied_at).to eq(msg2.created_at)
    expect(rec2.conversation_id).to eq(msg2.conversation_id)
  end

  it 'ignores context.id belonging to another person and never touches workspace B or another inbox' do
    camp_a1 = create_campaign(cfg_a1, name: 'WS A1')
    camp_a2 = create_campaign(cfg_a2, name: 'WS A2')
    camp_b1 = create_campaign(cfg_b1, name: 'WS B1')
    rec_a1_other = create_recipient(camp_a1, phone: '+201200007099', wamid: 'wamid.other.1', sent_at: 1.hour.ago)
    rec_a2 = create_recipient(camp_a2, phone: '+201200007001', wamid: 'wamid.a2.1', sent_at: 1.hour.ago)
    rec_b1 = create_recipient(camp_b1, phone: '+201200007001', wamid: 'wamid.b1.1', sent_at: 1.hour.ago)

    receive_whatsapp(inbox: cfg_a1.inbox, from: '201200007001', text: 'Hi', context_id: 'wamid.other.1', msg_id: 'wamid.in.iso')

    expect(rec_a1_other.reload.replied_at).to be_nil
    expect(rec_a2.reload.replied_at).to be_nil
    expect(rec_b1.reload.replied_at).to be_nil
  end

  it 'counts a stop keyword as both an opt-out and a reply' do
    camp = create_campaign(cfg_a1, name: 'Stop Reply Camp')
    rec = create_recipient(camp, wamid: 'wamid.stop.1', sent_at: 1.hour.ago)

    msg = receive_whatsapp(inbox: cfg_a1.inbox, text: 'STOP', msg_id: 'wamid.in.stop')

    expect(rec.reload.replied_at).to eq(msg.created_at)
    expect(rec.conversation_id).to eq(msg.conversation_id)
    opt_out = Omni::CampaignOptOut.for_account(account_a.id).find_by(phone_hmac: Omni::PhoneHmac.for_phone('+201200007001'))
    expect(opt_out&.source).to eq('keyword')
  end

  it 'sets replied_at and conversation_id only once when a second message or a retry runs' do
    camp = create_campaign(cfg_a1, name: 'Race Camp')
    rec = create_recipient(camp, wamid: 'wamid.race.1', sent_at: 1.hour.ago)
    contact = Contact.create!(account: account_a, name: 'Race User', phone_number: '+201200007001')
    ci = ContactInbox.create!(contact: contact, inbox: cfg_a1.inbox, source_id: '201200007001')
    conv = Conversation.create!(account: account_a, inbox: cfg_a1.inbox, contact: contact, contact_inbox: ci)
    t1 = 10.minutes.ago.change(usec: 0)
    t2 = 5.minutes.ago.change(usec: 0)

    msg1 = conv.messages.create!(account: account_a, inbox: cfg_a1.inbox, sender: contact,
                                 message_type: :incoming, content: 'First', created_at: t1)
    msg2 = conv.messages.create!(account: account_a, inbox: cfg_a1.inbox, sender: contact,
                                 message_type: :incoming, content: 'Second', created_at: t2)

    expect(rec.reload.replied_at.to_i).to eq(t1.to_i)
    expect(rec.conversation_id).to eq(conv.id)
    expect(described_class.handle!(msg2)).to be_nil
    expect(described_class.handle!(msg1)).to be_nil
    expect(rec.reload.replied_at.to_i).to eq(t1.to_i)
    # The tag is on the record the later callbacks hold, and is not waiting to be written again.
    expect(conv.custom_attributes).to include('campaign_id' => camp.id)
    expect(conv.changed).not_to include('custom_attributes')
  end

  it 'matches recipients by bsuid_hmac and honors custom campaign_reply_attribution_hours' do
    Omni::WorkspaceSetting.create!(account: account_a, campaign_reply_attribution_hours: 12)
    camp = create_campaign(cfg_a1, name: 'BSUID Camp')
    rec_old = create_recipient(camp, phone: nil, bsuid: 'EG.123456789', wamid: 'wamid.bsuid.old', sent_at: 20.hours.ago)
    rec_new = create_recipient(camp, phone: nil, bsuid: 'EG.987654321', wamid: 'wamid.bsuid.new', sent_at: 6.hours.ago)

    contact1 = Contact.create!(account: account_a, name: 'BSUID Old')
    ci1 = ContactInbox.create!(contact: contact1, inbox: cfg_a1.inbox, source_id: 'EG.123456789')
    conv1 = Conversation.create!(account: account_a, inbox: cfg_a1.inbox, contact: contact1, contact_inbox: ci1)
    conv1.messages.create!(account: account_a, inbox: cfg_a1.inbox, sender: contact1, message_type: :incoming, content: 'Late')
    expect(rec_old.reload.replied_at).to be_nil

    contact2 = Contact.create!(account: account_a, name: 'BSUID New')
    ci2 = ContactInbox.create!(contact: contact2, inbox: cfg_a1.inbox, source_id: 'EG.987654321')
    conv2 = Conversation.create!(account: account_a, inbox: cfg_a1.inbox, contact: contact2, contact_inbox: ci2)
    msg2 = conv2.messages.create!(account: account_a, inbox: cfg_a1.inbox, sender: contact2, message_type: :incoming, content: 'Hi')
    expect(rec_new.reload.replied_at).to eq(msg2.reload.created_at)
  end

  it 'keeps the inbound message and enqueues CampaignReplyRetryJob with only message_id on error' do
    calls = 0
    allow(Omni::CampaignRecipient).to receive(:for_account).and_wrap_original do |original, *args|
      (calls += 1) == 1 ? raise(ActiveRecord::ConnectionNotEstablished) : original.call(*args)
    end
    camp = create_campaign(cfg_a1, name: 'Retry Camp')
    rec = create_recipient(camp, wamid: 'wamid.retry.1', sent_at: 1.hour.ago)

    msg = nil
    expect { msg = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Hello', msg_id: 'wamid.in.retry') }
      .to have_enqueued_job(Omni::CampaignReplyRetryJob)
    expect(msg).to be_persisted
    expect(rec.reload.replied_at).to be_nil

    job = ActiveJob::Base.queue_adapter.enqueued_jobs.find { |entry| entry['job_class'] == 'Omni::CampaignReplyRetryJob' }
    expect(job['arguments']).to eq([msg.id])

    Omni::CampaignReplyRetryJob.perform_now(msg.id)
    expect(rec.reload.replied_at).to eq(msg.created_at)
  end

  it 'forgets the rolled-back campaign message when the claim fails, so the reply quotes nothing' do
    create_recipient(create_campaign(cfg_a1, name: 'Rollback Camp'), wamid: 'wamid.rollback')
    allow_any_instance_of(described_class).to receive(:record_reply_event!).and_raise(ActiveRecord::LockWaitTimeout)
    message = receive_whatsapp(inbox: cfg_a1.inbox, context_id: 'wamid.rollback', msg_id: 'wamid.in.rollback')
    before = message.content_attributes

    expect { described_class.new(message).call }.to raise_error(ActiveRecord::LockWaitTimeout)
    expect(message.content_attributes).to eq(before)
    expect(message.content_attributes.to_h.with_indifferent_access[:in_reply_to]).to be_blank
    expect(message).not_to be_changed
  end

  it 'keeps non-campaign WhatsApp context clearing and other channels unchanged in InReplyToMessageBuilder' do
    web_channel = Channel::WebWidget.create!(account: account_a, website_url: 'https://reply-other.example.test')
    web_inbox = Inbox.create!(account: account_a, name: 'Web Other', channel: web_channel)
    web_contact = Contact.create!(account: account_a, name: 'Web Visitor')
    web_ci = ContactInbox.create!(contact: web_contact, inbox: web_inbox, source_id: SecureRandom.uuid)
    web_conv = Conversation.create!(account: account_a, inbox: web_inbox, contact: web_contact, contact_inbox: web_ci)

    web_msg = web_conv.messages.create!(
      account: account_a, inbox: web_inbox, sender: web_contact, message_type: :incoming,
      content: 'Web reply', content_attributes: { in_reply_to_external_id: 'wamid.does-not-exist' }
    )
    expect(web_msg.reload.content_attributes['in_reply_to_external_id']).to be_nil

    camp = create_campaign(cfg_a1, name: 'KeepCtx Camp')
    create_recipient(camp, wamid: 'wamid.real.ctx', sent_at: 80.hours.ago)
    wa_unknown = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Unknown ctx', context_id: 'wamid.unknown.ctx', msg_id: 'wamid.in.unkctx')
    expect(wa_unknown.content_attributes['in_reply_to_external_id']).to be_nil

    wa_web_camp_ctx = web_conv.messages.create!(
      account: account_a, inbox: web_inbox, sender: web_contact, message_type: :incoming,
      content: 'Cross channel', content_attributes: { in_reply_to_external_id: 'wamid.real.ctx' }
    )
    expect(wa_web_camp_ctx.reload.content_attributes['in_reply_to_external_id']).to be_nil
  end

  it 'stores the customer message when the context lookup fails in the database' do
    camp = create_campaign(cfg_a1, name: 'Savepoint Camp')
    create_recipient(camp, wamid: 'wamid.sp.1', sent_at: 1.hour.ago)
    failed = false
    # A real SQL error, once: only PostgreSQL can show the aborted transaction.
    allow(Omni::CampaignRecipientIdentity).to receive(:matches_scope).and_wrap_original do |original, *args|
      next original.call(*args) if failed

      failed = true
      ActiveRecord::Base.connection.execute('SELECT 1/0')
    end

    msg = receive_whatsapp(inbox: cfg_a1.inbox, text: 'Hello', context_id: 'wamid.sp.1', msg_id: 'wamid.in.sp')

    expect(failed).to be(true)
    expect(msg).to be_persisted
  end

  it 'queues the retry job again while the database is still down' do
    allow(Message).to receive(:find_by).and_raise(ActiveRecord::ConnectionNotEstablished)

    expect { Omni::CampaignReplyRetryJob.perform_now(1) }.to have_enqueued_job(Omni::CampaignReplyRetryJob)
  end
end
