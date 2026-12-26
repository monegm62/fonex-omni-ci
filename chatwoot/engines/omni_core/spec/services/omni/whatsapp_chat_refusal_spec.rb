# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# A14: what Meta answers to a chat message counts for the number and the person, as a campaign's answers do.
RSpec.describe 'Meta refuses a WhatsApp chat message' do
  let!(:account) { Account.create!(name: 'Refusal WS') }
  let!(:other) { Account.create!(name: 'Refusal other WS') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    Redis::Alfred.with { |conn| conn.keys('*omni:wa:refusal:*').each { |key| conn.del(key.delete_prefix('alfred:')) } }
  end
  let!(:config) { number(account, '+201200006801', 'pn-ref-1') }
  let!(:foreign) { number(other, '+201200006802', 'pn-ref-2') }
  let(:hmac) { Omni::PhoneHmac.for_phone('+201200006810') }

  def number(workspace, phone, pn_id)
    channel = Channel::Whatsapp.create!(
      account: workspace, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => pn_id, 'business_account_id' => 'waba-ref', 'app_secret' => 'sec' }
    )
    inbox = Inbox.create!(account: workspace, name: "WA #{pn_id}", channel: channel)
    Omni::ChannelConfig.create!(account: workspace, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: pn_id.tr('-', '_'), brand_label: 'R')
  end

  def conversation
    @conversation ||= begin
      contact = Contact.create!(account: account, name: 'Refusal Demo', phone_number: '+201200006810')
      link = ContactInbox.create!(contact: contact, inbox: config.inbox, source_id: '201200006810')
      Conversation.create!(account: account, inbox: config.inbox, contact: contact, contact_inbox: link)
    end
  end

  def reply(source_id: nil)
    conversation.messages.create!(account: account, inbox: config.inbox, message_type: :outgoing, content: 'Hello', source_id: source_id)
  end

  def refused(code)
    message = reply(source_id: "wamid.#{SecureRandom.hex(6)}")
    status = { id: message.source_id, status: 'failed', timestamp: Time.current.to_i.to_s, errors: [{ code: code, title: 'Refused' }] }
    params = { entry: [{ changes: [{ field: 'messages', value: { statuses: [status] } }] }] }.with_indifferent_access
    Whatsapp::IncomingMessageWhatsappCloudService.new(inbox: config.inbox, params: params).perform
    message.reload
  end

  def alerts = Omni::AuditLog.where(account_id: [account.id, other.id]).alerts

  { 131_042 => 'billing', 131_048 => 'spam_limit', 131_031 => 'account_restricted', 368 => 'account_restricted' }.each do |code, reason|
    it "closes the number to templates and rings once after #{code}" do
      expect([refused(code), refused(code)].map(&:status)).to eq(%w[failed failed])

      expect(Omni::CampaignSendGate.restriction_state(config.reload)).to include(reason: reason, active: true)
      expect(foreign.reload.restriction_reason).to be_nil
      expect(alerts.map { |row| [row.account_id, row.action, row.metadata['restriction']] })
        .to eq([[account.id, 'whatsapp.account_restricted', reason]])
    end
  end

  it 'does the same when the answer to the request itself says so' do
    stub_request(:post, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-ref-1/messages\z})
      .to_return(status: 400, headers: { 'Content-Type' => 'application/json' }, body: { error: { code: 131_042,
                                                                                                  message: 'Payment' } }.to_json)
    conversation.messages.create!(account: account, inbox: config.inbox, message_type: :incoming, content: 'Hi',
                                  sender: conversation.contact)
    message = reply
    Whatsapp::SendOnWhatsappService.new(message: message).perform

    expect(message.reload).to be_failed
    expect(config.reload.restriction_reason).to eq('billing')
    expect(alerts.count).to eq(1)
  end

  it 'keeps a refused person off the marketing list, and a person Meta spares waits a day' do
    refused(131_050)
    expect(Omni::CampaignOptOut.for_account(account.id).pluck(:phone_hmac, :source)).to eq([[hmac, 'meta_131050']])

    refused(131_049)
    row = Omni::CampaignCooldown.for_account(account.id).sole
    expect(row).to have_attributes(phone_hmac: hmac, reason_code: '131049', cooldown_until: be_within(1.minute).of(24.hours.from_now))
    expect(alerts).to be_empty
    expect(config.reload.restriction_reason).to be_nil
  end

  it 'changes nothing after a refusal of that one message' do
    refused(131_026)

    expect(alerts).to be_empty
    expect(Omni::CampaignCooldown.for_account(account.id)).to be_empty
  end
end
