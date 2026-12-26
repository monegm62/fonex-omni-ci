# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# Creating a WhatsApp channel subscribes the app and registers this server with Meta (fake Graph).
RSpec.describe 'WhatsApp webhook subscription', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Hook Demo') }
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-hook-admin', 'email' => 'hook.admin@demo.local',
                                          'name' => 'Admin Demo', 'omni_roles' => ['omni_admin'])
    { 'Authorization' => "Bearer #{token}" }
  end
  let!(:app_call) { stub_request(:post, %r{graph\.facebook\.com/.+/20077/subscribed_apps}).to_return(meta({ success: true })) }
  let!(:number_call) { stub_request(:post, %r{graph\.facebook\.com/v[\d.]+/10077\z}).to_return(meta({ success: true })) }
  let(:public_url) { 'https://omni.example.com' }

  around do |example|
    prev = ENV.fetch('OMNI_DEFAULT_WORKSPACE_ID', nil)
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = workspace.id.to_s
    with_modified_env(FRONTEND_URL: public_url) { example.run }
  ensure
    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = prev
  end

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
  end

  def meta(body, status: 200)
    { status: status, body: body.to_json, headers: { 'Content-Type' => 'application/json' } }
  end

  def create_channel
    post '/api/omni/v1/channels',
         params: { channel_kind: 'whatsapp_cloud', name: 'Acme WA', tag: 'acme_wa_hook', phone_number: '+15550100077',
                   phone_number_id: '10077', business_account_id: '20077', api_key: 'demo-hook-token', app_secret: 'demo-hook-secret' },
         headers: headers
    expect(response).to have_http_status(:created)
    response.parsed_body['channel']
  end

  def stored_token
    Channel::Whatsapp.find_by!(account_id: workspace.id).provider_config['webhook_verify_token']
  end

  it 'subscribes the app and registers an address with a token our controller accepts' do
    channel = create_channel

    expect(app_call).to have_been_requested.once
    override = { override_callback_uri: "#{public_url}/webhooks/whatsapp/+15550100077", verify_token: stored_token }
    expect(number_call.with(body: { webhook_configuration: override })).to have_been_requested.once
    expect(channel['webhook_verify_token']).to eq(stored_token)
    expect(channel.dig('channel_details', 'webhook_error')).to be_nil

    get '/webhooks/whatsapp/+15550100077', params: { 'hub.verify_token' => stored_token, 'hub.challenge' => '4321' }
    expect(response).to have_http_status(:ok)
    expect(response.body).to include('4321')
  end

  it 'keeps the channel when Meta refuses, without Meta words or secrets, and can try again' do
    stub_request(:post, %r{graph\.facebook\.com/.+/20077/subscribed_apps})
      .to_return(meta({ error: { message: 'Meta words', code: 100 } }, status: 400))
      .then.to_return(meta({ success: true }))
    logged = []
    allow(Rails.logger).to receive(:warn) { |line| logged << line }
    allow(Rails.logger).to receive(:error) { |line| logged << line }

    channel = create_channel

    expect(channel.dig('channel_details', 'webhook_error')).to eq('refused')
    expect(response.body).not_to include('Meta words', 'demo-hook-token', 'demo-hook-secret')
    expect(logged.join).not_to include('demo-hook-token', 'demo-hook-secret', stored_token)

    post "/api/omni/v1/channels/#{channel['id']}/subscribe-webhook", headers: headers

    expect(response).to have_http_status(:ok)
    expect(response.parsed_body.dig('channel', 'channel_details', 'webhook_error')).to be_nil
    expect(Omni::AuditLog.where(account_id: workspace.id, action: 'channel.webhook_subscribed')).to exist
  end

  context 'when the server address is not public' do
    let(:public_url) { 'http://192.168.1.20:3000' }

    it 'saves the channel, says why and calls nobody' do
      channel = create_channel

      expect(channel.dig('channel_details', 'webhook_error')).to eq('address_not_public')
      expect(app_call).not_to have_been_requested
      expect(number_call).not_to have_been_requested
    end
  end

  def config_id = Omni::ChannelConfig.find_by!(account_id: workspace.id).id

  def shown
    get "/api/omni/v1/channels/#{config_id}", headers: headers
    response.parsed_body.dig('channel', 'channel_details')
  end

  it 'says so for a number connected before subscriptions existed, until it is subscribed' do
    create_channel
    channel = Channel::Whatsapp.find_by!(account_id: workspace.id)
    channel.update_column(:provider_config, channel.provider_config.except('webhook_subscribed'))

    expect(shown['webhook_error']).to eq('not_subscribed')
    post "/api/omni/v1/channels/#{config_id}/subscribe-webhook", headers: headers
    expect(shown['webhook_error']).to be_nil
  end

  it 'subscribes again when the token changes' do
    create_channel
    patch "/api/omni/v1/channels/#{config_id}", params: { api_key: 'new-demo-token' }, headers: headers
    patch "/api/omni/v1/channels/#{config_id}", params: { name: 'Acme WA 2' }, headers: headers

    expect(app_call).to have_been_requested.twice
  end

  it 'leaves the rest of the stored settings alone when it tries again' do
    create_channel
    channel = Channel::Whatsapp.find_by!(account_id: workspace.id)
    subscriber = Omni::WhatsappWebhookSubscriber.new(channel)
    Channel::Whatsapp.where(id: channel.id).update_all("provider_config = jsonb_set(provider_config, '{token_alerted}', 'true')")

    subscriber.call

    expect(channel.reload.provider_config).to include('token_alerted' => true, 'webhook_subscribed' => true)
  end

  it 'is refused to an agent and to another workspace' do
    create_channel
    id = config_id
    agent = OmniJwtTestHelper.build_token('sub' => 'sub-hook-agent', 'email' => 'hook.agent@demo.local',
                                          'name' => 'Agent Demo', 'omni_roles' => ['omni_agent'])
    post "/api/omni/v1/channels/#{id}/subscribe-webhook", headers: { 'Authorization' => "Bearer #{agent}" }
    expect(response).to have_http_status(:forbidden)

    ENV['OMNI_DEFAULT_WORKSPACE_ID'] = Account.create!(name: 'Other Hook Demo').id.to_s
    other = OmniJwtTestHelper.build_token('sub' => 'sub-hook-other', 'email' => 'hook.other@demo.local',
                                          'name' => 'Other Demo', 'omni_roles' => ['omni_admin'])
    post "/api/omni/v1/channels/#{id}/subscribe-webhook", headers: { 'Authorization' => "Bearer #{other}" }
    expect(response).to have_http_status(:not_found)
    expect(app_call).to have_been_requested.once
  end

  context 'when the server address is a private https one' do
    let(:public_url) { 'https://192.168.1.20' }

    it 'calls nobody' do
      expect(create_channel.dig('channel_details', 'webhook_error')).to eq('address_not_public')
      expect(app_call).not_to have_been_requested
    end
  end

  it 'leaves the number marked refused when the request is cut off mid-call' do
    create_channel
    cut_off = Class.new(Exception) # rubocop:disable Lint/InheritException
    stub_request(:post, %r{graph\.facebook\.com/.+/20077/subscribed_apps}).to_raise(cut_off)
    channel = Channel::Whatsapp.find_by!(account_id: workspace.id)

    expect { Omni::WhatsappWebhookSubscriber.new(channel).call }.to raise_error(cut_off)

    expect(channel.reload.provider_config['webhook_error']).to eq('refused')
  end

  it 'gives the app callback address until an account event or a verification reaches it' do
    create_channel
    expect(shown['app_callback_url']).to eq("#{public_url}/webhooks/whatsapp")

    allow(GlobalConfigService).to receive(:load).and_call_original
    allow(GlobalConfigService).to receive(:load).with('WHATSAPP_WEBHOOK_VERIFY_TOKEN', nil).and_return('demo-app-token')
    get '/webhooks/whatsapp', params: { 'hub.verify_token' => 'demo-app-token', 'hub.challenge' => '1' }

    expect(shown['app_callback_url']).to be_nil
  end

  it 'does not try for another kind of channel' do
    post '/api/omni/v1/channels', params: { channel_kind: 'webchat', name: 'Web', tag: 'web_hook',
                                            website_url: 'https://www.example.com' }, headers: headers
    post "/api/omni/v1/channels/#{response.parsed_body.dig('channel', 'id')}/subscribe-webhook", headers: headers

    expect(response).to have_http_status(:unprocessable_entity)
    expect(app_call).not_to have_been_requested
  end

  context 'when only the webhooks have a public address' do
    let(:public_url) { 'https://192.168.1.20' }
    let(:meta_url) { 'https://hooks.example.com' }

    around { |example| with_modified_env(META_WEBHOOK_BASE_URL: "#{meta_url}/") { example.run } }

    it 'registers and shows that address, keeping the site on its own' do
      channel = create_channel

      override = { override_callback_uri: "#{meta_url}/webhooks/whatsapp/+15550100077", verify_token: stored_token }
      expect(number_call.with(body: { webhook_configuration: override })).to have_been_requested.once
      expect(channel.dig('channel_details', 'webhook_error')).to be_nil
      expect(channel['webhook_url']).to eq("#{meta_url}/webhooks/whatsapp/+15550100077")
      expect(channel.dig('channel_details', 'app_callback_url')).to eq("#{meta_url}/webhooks/whatsapp")
    end
  end

  context 'when the webhook address is not public' do
    around { |example| with_modified_env(META_WEBHOOK_BASE_URL: 'http://hooks.example.com') { example.run } }

    it 'calls nobody, however public the site is' do
      expect(create_channel.dig('channel_details', 'webhook_error')).to eq('address_not_public')
      expect(app_call).not_to have_been_requested
    end
  end

  it 'treats a blank webhook address as not set' do
    with_modified_env(META_WEBHOOK_BASE_URL: '') do
      channel = create_channel

      expect(channel['webhook_url']).to eq('http://www.example.com/webhooks/whatsapp/+15550100077')
      expect(channel.dig('channel_details', 'app_callback_url')).to eq("#{public_url}/webhooks/whatsapp")
      expect(number_call).to have_been_requested.once
    end
  end
end
