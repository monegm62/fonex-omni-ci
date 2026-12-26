# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'

# A19, A38: what an Admin sees and chooses in the settings of a WhatsApp number.
RSpec.describe 'How a WhatsApp number sends marketing templates', type: :request do
  let!(:workspace) { Account.create!(name: 'Marketing settings demo') }
  let(:config) { number(workspace, '+201200007401', 'pn-set-1') }
  let(:path) { "/api/omni/v1/channels/#{config.id}" }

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
  end

  def number(account, phone, phone_number_id)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: phone, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'secret-token', 'phone_number_id' => phone_number_id, 'business_account_id' => 'waba-set',
                         'app_secret' => 's' }
    )
    inbox = Inbox.create!(account: account, name: phone, channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: phone_number_id, brand_label: 'WA')
  end

  def headers(role = 'admin')
    token = OmniJwtTestHelper.build_token('sub' => "sub-set-#{role}", 'email' => "set.#{role}@demo.local", 'name' => role,
                                          'omni_roles' => ["omni_#{role}"])
    { 'Authorization' => "Bearer #{token}" }
  end

  def details = response.parsed_body.dig('channel', 'channel_details')

  def route_of(target) = Omni::WhatsappMarketingRoute.new(Channel::Whatsapp.find(target.inbox.channel_id))

  it 'shows the address in use and what is missing, automatic by default' do
    get path, headers: headers

    expect(details['messaging_account_id']).to be_nil
    expect(details['marketing_api'])
      .to eq('route' => 'automatic', 'address' => 'messages', 'missing' => 'not_checked', 'checked_at' => nil)
  end

  it 'keeps the choice and the Messaging account, and empties the account again, without losing the connection' do
    patch path, params: { marketing_route: 'marketing_messages', messaging_account_id: ' 15550100123 ' }, headers: headers
    expect(response).to have_http_status(:ok)
    expect(details).to include('messaging_account_id' => '15550100123')
    expect(details['marketing_api']).to include('route' => 'marketing_messages', 'address' => 'marketing_messages')

    patch path, params: { messaging_account_id: '' }, headers: headers
    expect(details['messaging_account_id']).to be_nil
    expect(details['marketing_api']).to include('route' => 'marketing_messages')
    expect(Channel::Whatsapp.find(config.inbox.channel_id).provider_config)
      .to include('api_key' => 'secret-token', 'phone_number_id' => 'pn-set-1')
  end

  it 'forgets the Messaging account when the number moves to another business account' do
    patch path, params: { messaging_account_id: '15550100123' }, headers: headers
    patch path, params: { api_key: 'new-token' }, headers: headers
    expect(details['messaging_account_id']).to eq('15550100123')

    patch path, params: { business_account_id: 'waba-new' }, headers: headers
    expect(response).to have_http_status(:ok)
    expect(details).to include('business_account_id' => 'waba-new', 'messaging_account_id' => nil)
  end

  it 'refuses an unknown choice and an account that is not a number, and keeps nothing of them' do
    [{ marketing_route: 'both' }, { messaging_account_id: 'my account' }].each do |wrong|
      patch path, params: { name: 'Changed', **wrong }, headers: headers
      expect(response).to have_http_status(:unprocessable_entity)
    end

    expect(Inbox.find(config.inbox_id).name).to eq('+201200007401')
    expect(route_of(config)).to have_attributes(route: 'automatic', messaging_account_id: nil)
  end

  it 'is for Admins of this workspace only' do
    foreign = number(Account.create!(name: 'Foreign'), '+201200007402', 'pn-set-2')
    patch path, params: { marketing_route: 'cloud_api' }, headers: headers('agent')
    expect(response).to have_http_status(:forbidden)
    patch "/api/omni/v1/channels/#{foreign.id}", params: { marketing_route: 'cloud_api' }, headers: headers
    expect(response).to have_http_status(:not_found)

    expect([config, foreign].map { |target| route_of(target).route }).to all(eq('automatic'))
  end
end
