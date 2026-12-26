# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe Omni::CampaignStatusHandler do
  let!(:account_a) { Account.create!(name: 'Status WS A') }
  let!(:account_b) { Account.create!(name: 'Status WS B') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
  end

  def create_wa_config(account, phone:, pn_id:, tag:)
    ch = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-st', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: account, name: "WA #{tag}", channel: ch)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: tag, brand_label: tag)
  end

  let!(:cfg_a1) { create_wa_config(account_a, phone: '+201200001101', pn_id: 'pn-st-a1', tag: 'st_a1') }
  let!(:cfg_a2) { create_wa_config(account_a, phone: '+201200001102', pn_id: 'pn-st-a2', tag: 'st_a2') }
  let!(:cfg_b1) { create_wa_config(account_b, phone: '+201200001201', pn_id: 'pn-st-b1', tag: 'st_b1') }

  let!(:campaign_a1) do
    Omni::Campaign.create!(
      account: account_a, channel_config: cfg_a1, inbox: cfg_a1.inbox,
      name: 'Status Camp', template_name: 'promo', template_language: 'en_US',
      template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
    )
  end

  def create_recipient(status: 'sending', wamid: nil, phone: '+201200005001', campaign: campaign_a1, account: account_a)
    Omni::CampaignRecipient.create!(
      campaign: campaign, account: account, phone_e164: phone,
      phone_hmac: Omni::PhoneHmac.for_phone(phone), status: status, wamid: wamid
    )
  end

  it 'matches by biz_opaque_callback_data, fills wamid and pricing, and prevents cross-tenant/cross-inbox updates' do
    rec = create_recipient(status: 'unknown', wamid: nil)
    ts = Time.utc(2026, 12, 22, 12, 0, 0)

    # Wrong account must never update recipient.
    expect(described_class.handle!(
             inbox: cfg_b1.inbox,
             status: { 'id' => 'wamid.cr.1', 'status' => 'delivered', 'timestamp' => ts.to_i.to_s,
                       'biz_opaque_callback_data' => "omni-cr:#{rec.id}" }
           )).to be_nil
    expect(rec.reload.status).to eq('unknown')

    # Wrong inbox in same account must never update recipient.
    expect(described_class.handle!(
             inbox: cfg_a2.inbox,
             status: { 'id' => 'wamid.cr.1', 'status' => 'delivered', 'timestamp' => ts.to_i.to_s,
                       'biz_opaque_callback_data' => "omni-cr:#{rec.id}" }
           )).to be_nil
    expect(rec.reload.status).to eq('unknown')

    # Correct inbox updates recipient and stores pricing metadata.
    described_class.handle!(
      inbox: cfg_a1.inbox,
      status: {
        'id' => 'wamid.cr.1', 'status' => 'sent', 'timestamp' => ts.to_i.to_s,
        'biz_opaque_callback_data' => "omni-cr:#{rec.id}",
        'pricing' => { 'category' => 'marketing', 'billable' => true }
      }
    )
    expect(rec.reload).to have_attributes(
      status: 'sent', message_status: 'sent', wamid: 'wamid.cr.1',
      sent_at: ts, pricing_category: 'marketing', billable: true
    )
  end

  it 'falls back to wamid, protects against out-of-order statuses, and makes replays no-ops' do
    rec = create_recipient(status: 'sent', wamid: 'wamid.ooo.1')
    t1 = Time.utc(2026, 12, 22, 12, 5, 0)
    t2 = Time.utc(2026, 12, 22, 12, 10, 0)

    described_class.handle!(inbox: cfg_a1.inbox, status: { 'id' => 'wamid.ooo.1', 'status' => 'read', 'timestamp' => t2.to_i })
    expect(rec.reload).to have_attributes(status: 'read', read_at: t2, delivered_at: t2, message_status: 'read')

    # Late delivered must not downgrade status or overwrite timestamps.
    expect(described_class.handle!(
             inbox: cfg_a1.inbox, status: { 'id' => 'wamid.ooo.1', 'status' => 'delivered', 'timestamp' => t1.to_i }
           )).to be_nil
    expect(rec.reload).to have_attributes(status: 'read', read_at: t2, delivered_at: t2, message_status: 'read')

    # Replay of read is a no-op.
    expect(described_class.handle!(
             inbox: cfg_a1.inbox, status: { 'id' => 'wamid.ooo.1', 'status' => 'read', 'timestamp' => (t2 + 60).to_i }
           )).to be_nil
    expect(rec.reload.read_at).to eq(t2)
  end

  it 'lets failed override sent/unknown/held but never delivered/read, and records held_for_quality_assessment' do
    held_rec = create_recipient(status: 'sending', wamid: 'wamid.held.1', phone: '+201200005002')
    described_class.handle!(
      inbox: cfg_a1.inbox,
      status: { 'id' => 'wamid.held.1', 'status' => 'held_for_quality_assessment', 'timestamp' => Time.utc(2026, 12, 22, 12, 0).to_i }
    )
    expect(held_rec.reload).to have_attributes(status: 'held', message_status: 'held_for_quality_assessment')

    described_class.handle!(
      inbox: cfg_a1.inbox,
      status: { 'id' => 'wamid.held.1', 'status' => 'failed', 'timestamp' => Time.utc(2026, 12, 22, 12, 1).to_i,
                'errors' => [{ 'code' => 135_000, 'title' => 'Message paused for quality' }] }
    )
    expect(held_rec.reload).to have_attributes(
      status: 'failed', message_status: 'failed', error_code: '135000', error_title: 'Message paused for quality'
    )

    delivered_rec = create_recipient(status: 'delivered', wamid: 'wamid.del.1', phone: '+201200005003')
    described_class.handle!(
      inbox: cfg_a1.inbox,
      status: { 'id' => 'wamid.del.1', 'status' => 'failed', 'errors' => [{ 'code' => 131_026, 'title' => 'Undeliverable' }] }
    )
    expect(delivered_rec.reload.status).to eq('delivered')
  end

  # wa-5: Meta's last warning before it disables a portfolio.
  it 'takes held messages that Meta drops as bad feedback: one alert, and nothing more goes out for a day' do
    campaign_a1.update!(status: 'completed')
    tonight = campaign_a1.dup.tap { |copy| copy.update!(status: 'scheduled', idempotency_key: SecureRandom.uuid) }
    other_number = campaign_a1.dup.tap do |copy|
      copy.update!(status: 'running', channel_config: cfg_a2, inbox: cfg_a2.inbox, idempotency_key: SecureRandom.uuid)
    end
    5.times do |i|
      create_recipient(status: 'held', wamid: "wamid.pace.#{i}", phone: "+20120000502#{i}")
      described_class.handle!(
        inbox: cfg_a1.inbox,
        status: { 'id' => "wamid.pace.#{i}", 'status' => 'failed', 'errors' => [{ 'code' => 135_000, 'title' => 'Dropped' }] }
      )
    end

    expect([tonight, other_number].map { |c| c.reload.pause_reason }).to eq(%w[portfolio_pacing portfolio_pacing])
    expect(cfg_a1.reload).to have_attributes(restriction_reason: 'portfolio_pacing',
                                             restricted_until: be_within(1.minute).of(24.hours.from_now))
    expect(cfg_b1.reload.restriction_reason).to be_nil
    alerts = Omni::AuditLog.where(account_id: account_a.id).alerts
    expect(alerts.pluck(:action)).to eq(['whatsapp.account_restricted'])
    expect(alerts.first.metadata).to include('restriction' => 'portfolio_pacing', 'channel' => 'WA st_a1')
  end

  it 'keeps the old answer for 135000 on a message that was never held' do
    create_recipient(status: 'sent', wamid: 'wamid.plain.1')
    described_class.handle!(
      inbox: cfg_a1.inbox, status: { 'id' => 'wamid.plain.1', 'status' => 'failed', 'errors' => [{ 'code' => 135_000, 'title' => 'x' }] }
    )

    expect(cfg_a1.reload.restriction_reason).to be_nil
    expect(campaign_a1.reload.unknown_error_streak).to eq(1)
  end

  it 'keeps a failed recipient failed when sent arrives late' do
    rec = create_recipient(status: 'failed', wamid: 'wamid.late.1')

    described_class.handle!(inbox: cfg_a1.inbox, status: { 'id' => 'wamid.late.1', 'status' => 'sent', 'timestamp' => Time.current.to_i })

    expect(rec.reload).to have_attributes(status: 'failed', sent_at: nil)
  end

  it 'processes a 3-status webhook batch updating both campaign recipients and ordinary messages' do
    rec_sent = create_recipient(status: 'sending', wamid: 'wamid.batch.1', phone: '+201200005004')
    contact = Contact.create!(account: account_a, name: 'Batch Contact', phone_number: '+201200005005')
    ci = ContactInbox.create!(contact: contact, inbox: cfg_a1.inbox, source_id: '201200005005')
    conv = Conversation.create!(account: account_a, inbox: cfg_a1.inbox, contact: contact, contact_inbox: ci)
    msg = conv.messages.create!(account: account_a, inbox: cfg_a1.inbox, message_type: :outgoing,
                                content: 'Hello', status: :sent, source_id: 'wamid.ordinary.1')

    payload = {
      entry: [{
        changes: [{
          field: 'messages',
          value: {
            statuses: [
              { id: 'wamid.batch.1', status: 'delivered', timestamp: Time.current.to_i.to_s },
              { id: 'wamid.batch.1', status: 'read', timestamp: (Time.current.to_i + 5).to_s },
              { id: 'wamid.ordinary.1', status: 'read', timestamp: Time.current.to_i.to_s }
            ]
          }
        }]
      }]
    }.with_indifferent_access

    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: cfg_a1.inbox, params: payload).perform
    expect(rec_sent.reload.status).to eq('read')
    expect(msg.reload.status).to eq('read')
  end

  describe 'one report' do
    def report(row, status)
      { id: "wamid.#{row.id}", status: status, timestamp: Time.current.to_i.to_s, biz_opaque_callback_data: "omni-cr:#{row.id}" }
    end

    def receive!(*statuses)
      payload = { entry: [{ changes: [{ field: 'messages', value: { statuses: statuses } }] }] }.with_indifferent_access
      Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: cfg_a1.inbox, params: payload).perform
    end

    def statements(&)
      seen = []
      ActiveSupport::Notifications.subscribed(lambda { |*, event|
        seen << event[:sql] unless event[:cached] || event[:name] == 'SCHEMA' || event[:sql].match?(/SAVEPOINT/)
      }, 'sql.active_record', &)
      seen
    end

    it 'reads the row once and writes it once' do
      row = create_recipient(status: 'sent', wamid: nil).tap { |created| created.update!(wamid: "wamid.#{created.id}") }

      expect(statements { receive!(report(row, 'delivered')) }.size).to eq(2)
      expect(row.reload.status).to eq('delivered')
    end

    it 'may come before the answer to the request it is about, which then changes nothing' do
      row = create_recipient(status: 'sending')
      row.update_columns(claimed_at: Time.current)
      answered = Omni::CampaignRecipient.find(row.id)
      receive!(report(row, 'read'))
      Omni::CampaignDispatcher.new(campaign_a1.id).send(:settle!, answered, status: 'sent', wamid: "wamid.#{row.id}", sent_at: Time.current)

      expect(row.reload).to have_attributes(status: 'read', wamid: "wamid.#{row.id}")
    end

    it 'never takes a row back, in whatever order the reports are read' do
      %w[sent delivered read].permutation.each_with_index do |order, index|
        row = create_recipient(phone: format('+2012000060%02d', index))
        order.each { |status| receive!(report(row, status)) }
        expect(row.reload.status).to eq('read')
      end
    end

    it 'still reaches the chat of a person who answered the campaign' do
      row = create_recipient(status: 'delivered', phone: '+201200005006').tap { |created| created.update!(wamid: "wamid.#{created.id}") }
      contact = Contact.create!(account: account_a, name: 'Answered', phone_number: '+201200005006')
      link = ContactInbox.create!(contact: contact, inbox: cfg_a1.inbox, source_id: '201200005006')
      chat = Conversation.create!(account: account_a, inbox: cfg_a1.inbox, contact: contact, contact_inbox: link)
      row.update_columns(conversation_id: chat.id, replied_at: Time.current)
      copy = chat.messages.create!(account: account_a, inbox: cfg_a1.inbox, message_type: :outgoing, content: 'Offer',
                                   status: :delivered, source_id: row.wamid)
      receive!(report(row, 'read'))

      expect(copy.reload.status).to eq('read')
    end
  end
end
