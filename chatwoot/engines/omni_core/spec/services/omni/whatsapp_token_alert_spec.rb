# frozen_string_literal: true

require_relative '../../omni_spec_helper'

RSpec.describe 'Admin alerts for WhatsApp', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Alert Demo') }
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-alert-admin', 'email' => 'alert.admin@demo.local',
                                          'name' => 'Admin Demo', 'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}" }
  end

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    example.run
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    post '/api/omni/v1/channels',
         params: { channel_kind: 'whatsapp_cloud', name: 'Acme WA', tag: 'acme_wa_alert', phone_number: '+15550100088',
                   phone_number_id: '10088', business_account_id: '20088', api_key: 'demo-token', app_secret: 'demo-secret' },
         headers: headers
  end

  def channel
    Channel::Whatsapp.find_by!(account_id: workspace.id)
  end

  def alerts
    get '/api/omni/v1/audit-logs', params: { alerts: true }, headers: headers
    response.parsed_body['audit_logs']
  end

  it 'records one token alert per token, whoever runs into it' do
    expect(Omni::WhatsappTokenAlert.call(channel)).to be(true)
    expect(Omni::WhatsappTokenAlert.call(channel)).to be(false)
    expect(alerts.pluck('action')).to eq(['whatsapp.token_invalid'])
    expect(alerts.first['metadata']).to include('channel' => 'Acme WA')

    config = Omni::ChannelConfig.find_by!(account_id: workspace.id)
    patch "/api/omni/v1/channels/#{config.id}", params: { api_key: 'new-demo-token' }, headers: headers

    expect(Omni::WhatsappTokenAlert.call(channel)).to be(true)
  end

  it 'does not let a late refusal of the old token use up the new one' do
    stale = channel
    config = Omni::ChannelConfig.find_by!(account_id: workspace.id)
    patch "/api/omni/v1/channels/#{config.id}", params: { api_key: 'new-demo-token' }, headers: headers

    expect(Omni::WhatsappTokenAlert.call(stale)).to be(false)
    expect(Omni::WhatsappTokenAlert.call(channel)).to be(true)
  end

  it 'is raised by a campaign paused for a refused token' do
    config = Omni::ChannelConfig.find_by!(account_id: workspace.id)
    campaign = Omni::Campaign.create!(
      account: workspace, channel_config: config, inbox: config.inbox, name: 'Demo', template_name: 'demo_tpl',
      template_language: 'en_US', template_category: 'MARKETING', idempotency_key: SecureRandom.uuid, status: 'running'
    )

    Omni::CampaignOutcomeService.pause_campaign!(campaign, 'token_invalid')

    expect(alerts.pluck('action')).to eq(['whatsapp.token_invalid'])
  end

  it 'is raised by the health check' do
    service = instance_double(Whatsapp::HealthService)
    allow(Whatsapp::HealthService).to receive(:new).and_return(service)
    refusal = Whatsapp::HealthService::ApiError.new(message: 'expired', http_status: 401, code: 190)
    allow(service).to receive(:sync_health_status!).and_raise(refusal)

    Channels::Whatsapp::HealthSyncJob.perform_now(channel)

    expect(alerts.pluck('action')).to eq(['whatsapp.token_invalid'])
  end

  it 'is raised by a refused normal send' do
    stub_request(:post, 'https://meta.example.com/send')
      .to_return(status: 401, body: { error: { code: 190, message: 'expired' } }.to_json,
                 headers: { 'Content-Type' => 'application/json' })
    refused = HTTParty.post('https://meta.example.com/send')

    channel.provider_service.send(:process_response, refused, nil)

    expect(alerts.pluck('action')).to eq(['whatsapp.token_invalid'])
  end

  it 'lists system pauses, but not the ones that resume by themselves or repeat the token alert' do
    %w[quality daily_limit token_invalid].each do |reason|
      Omni::AuditLog.record!(action: 'campaign.auto_paused', account_id: workspace.id, target_type: 'Omni::Campaign',
                             target_id: 1, metadata: { pause_reason: reason })
    end
    Omni::AuditLog.record!(action: 'channel.created', account_id: workspace.id)

    expect(alerts.map { |a| a.dig('metadata', 'pause_reason') }).to eq(['quality'])
  end
end
