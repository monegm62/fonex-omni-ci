# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# wa-7: Meta sends no event with the colour of a number, so the reading itself has to tell.
RSpec.describe 'The quality of a WhatsApp number' do
  let!(:account) { Account.create!(name: 'Quality WS') }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    stub_request(:get, %r{\Ahttps://graph\.facebook\.com/[^/]+/waba-qa(\?|\z)})
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' }, body: { id: 'waba-qa' }.to_json)
    Redis::Alfred.with { |conn| conn.keys('*omni:wa:quality:*').each { |key| conn.del(key.delete_prefix('alfred:')) } }
  end
  let!(:channel) do
    Channel::Whatsapp.create!(
      account: account, phone_number: '+201200006701', provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'demo-tok', 'phone_number_id' => 'pn-qa', 'business_account_id' => 'waba-qa', 'app_secret' => 'sec' }
    )
  end
  let!(:config) do
    inbox = Inbox.create!(account: account, name: 'WA Quality', channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: 'wa_quality', brand_label: 'Q')
  end

  def read(quality, status: 'CONNECTED')
    stub_request(:get, %r{\Ahttps://graph\.facebook\.com/[^/]+/pn-qa(\?|\z)})
      .to_return(status: 200, headers: { 'Content-Type' => 'application/json' },
                 body: { id: 'pn-qa', quality_rating: quality, status: status }.to_json)
    Whatsapp::HealthService.new(channel.reload).sync_health_status!
  end

  def alerts = Omni::AuditLog.where(account_id: account.id).alerts.where(action: 'whatsapp.quality_dropped').order(:id)

  it 'rings once for each step down, and not for a step up or the same colour' do
    %w[GREEN YELLOW YELLOW RED YELLOW GREEN].each { |colour| read(colour) }

    expect(alerts.map { |row| row.metadata['quality_rating'] }).to eq(%w[YELLOW RED])
    expect(alerts.first).to have_attributes(target_id: config.id.to_s, metadata: include('channel' => 'WA Quality'))
  end

  it 'rings when Meta flags the number' do
    read('GREEN')
    read('GREEN', status: 'FLAGGED')

    expect(alerts.map { |row| row.metadata['status'] }).to eq(['FLAGGED'])
  end

  it 'shows the colour on the channel page, and nothing before the first reading' do
    details = -> { Omni::ChannelSerializer.new.detail(config.reload)[:channel_details] }
    expect(details.call[:quality_rating]).to be_nil

    read('YELLOW')
    expect(details.call[:quality_rating]).to eq('YELLOW')
  end

  it 'says of a paused campaign that it belongs to a store' do
    campaign = Omni::Campaign.create!(
      account: account, channel_config: config, inbox: config.inbox, name: 'Store messages: order_shipped', template_name: 'x',
      template_language: 'en', template_category: 'UTILITY', idempotency_key: 'k', status: 'running', origin: 'store_event'
    )
    Omni::CampaignOutcomeService.pause_campaign!(campaign, 'quality')

    expect(Omni::AuditLog.find_by(account_id: account.id, action: 'campaign.auto_paused').metadata).to include('origin' => 'store_event')
  end
end
