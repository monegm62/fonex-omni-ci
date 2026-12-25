# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

RSpec.describe 'WhatsApp channel without an app secret', type: :request do
  let!(:workspace) { Account.create!(name: 'Acme Secret Demo') }
  let(:headers) do
    token = OmniJwtTestHelper.build_token('sub' => 'sub-as-admin', 'email' => 'as.admin@demo.local',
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
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    allow(Webhooks::WhatsappEventsJob).to receive(:perform_later)
  end

  def create_channel(app_secret)
    post '/api/omni/v1/channels',
         params: { channel_kind: 'whatsapp_cloud', name: 'Acme WA', tag: 'acme_wa_secret', phone_number: '+15550109055',
                   phone_number_id: '10055', business_account_id: '20055', api_key: 'demo-token', app_secret: app_secret },
         headers: headers
  end

  it 'cannot be created' do
    create_channel('')

    expect(response).to have_http_status(:unprocessable_entity)
    expect(Channel::Whatsapp.where(account_id: workspace.id)).to be_empty
  end

  it 'rejects unsigned webhooks and shows as disconnected when it already exists' do
    create_channel('demo-meta-app-secret')
    channel = Channel::Whatsapp.find_by!(account_id: workspace.id)
    channel.provider_config = channel.provider_config.except('app_secret')
    channel.save!(validate: false)

    post "/webhooks/whatsapp/#{channel.phone_number}",
         params: { object: 'whatsapp_business_account', entry: [] }.to_json,
         headers: { 'CONTENT_TYPE' => 'application/json' }
    expect(response).to have_http_status(:unauthorized)
    expect(Webhooks::WhatsappEventsJob).not_to have_received(:perform_later)

    get '/api/omni/v1/channels', headers: headers
    row = response.parsed_body['channels'].find { |c| c['tag'] == 'acme_wa_secret' }
    expect(row).to include('connection_status' => 'disconnected', 'last_error' => 'App secret is required')
  end
end
