# frozen_string_literal: true

require_relative '../../../../omni_owner_helper'
require_relative '../../../../meta_webhook_helper'

# Each company has its own Meta app: the secret of one that another company uses is refused.
# All names, ids and secrets are invented.
RSpec.describe 'A Meta app that another company uses', type: :request do
  include_context 'with an installation owner'
  include MetaWebhookHelper

  let!(:other) { Account.create!(name: 'Rival Trading Demo') }
  let(:secret) { 'aaaabbbbccccddddeeeeffff00001111' }
  let(:admin_headers) { member_headers('app.admin@demo.local', 'admin').merge('X-Omni-Workspace-Id' => workspace.id.to_s) }

  before do
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:validate_provider_config?).and_return(true)
    allow_any_instance_of(Whatsapp::Providers::WhatsappCloudService).to receive(:sync_templates).and_return(true)
    allow_any_instance_of(Channel::Whatsapp).to receive(:setup_webhooks).and_return(true)
    Rails.cache.clear
  end

  def whatsapp_of(account, number:, app_secret: secret)
    channel = Channel::Whatsapp.create!(
      account: account, phone_number: number, provider: 'whatsapp_cloud',
      provider_config: { 'api_key' => 'tok', 'phone_number_id' => number.last(5), 'business_account_id' => "9#{number.last(4)}",
                         'app_secret' => app_secret }
    )
    inbox = Inbox.create!(account: account, name: "WA #{number.last(4)}", channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: 'whatsapp_cloud', tag: "wa_#{number.last(4)}")
  end

  def connect_whatsapp(app_secret, number: '+15550103001')
    post '/api/omni/v1/channels',
         params: { channel_kind: 'whatsapp_cloud', name: 'New number', tag: "new_#{number.last(4)}", phone_number: number,
                   phone_number_id: number.last(5), business_account_id: '20099', api_key: 'demo-token', app_secret: app_secret },
         headers: admin_headers, as: :json
  end

  def change_secret(config, app_secret)
    patch "/api/omni/v1/channels/#{config.id}", params: { app_secret: app_secret }, headers: admin_headers, as: :json
  end

  def expect_refused
    expect(response).to have_http_status(:unprocessable_entity)
    expect(response.parsed_body).to include('error' => 'meta_app_taken')
    expect(response.body).not_to include(secret, other.name, other.id.to_s)
  end

  it 'is refused for a new channel, whatever kind of channel the other company has' do
    whatsapp_of(other, number: '+15550103002')
    connect_whatsapp(secret)
    expect_refused
    connect_whatsapp(" #{secret} ")
    expect_refused
    expect(Omni::ChannelConfig.where(account_id: workspace.id)).to be_empty

    other.inboxes.destroy_all
    connect('facebook_comments', 'page-other', account: other, secret: secret)
    connect_whatsapp(secret)
    expect_refused
  end

  it 'is refused when it is put in a channel later, and that channel keeps its own' do
    connect('facebook_comments', 'page-other', account: other, secret: secret)
    own = connect('instagram_comments', 'ig-own', account: workspace, secret: 'own-secret')
    number = whatsapp_of(workspace, number: '+15550103003', app_secret: 'own-secret')

    change_secret(own, secret)
    expect_refused
    expect(own.reload.credentials['app_secret']).to eq('own-secret')
    change_secret(number, secret)
    expect_refused
    expect(number.inbox.channel.reload.provider_config['app_secret']).to eq('own-secret')
  end

  it 'keeps a secret that is already shared working, also when it is typed again or used for one more channel' do
    whatsapp_of(other, number: '+15550103004')
    shared = whatsapp_of(workspace, number: '+15550103005')

    change_secret(shared, secret)
    expect(response).to have_http_status(:ok)
    connect_whatsapp(secret)
    expect(response).to have_http_status(:created)
  end

  it 'is free again when the other company is closed, and is never asked about without a secret' do
    whatsapp_of(other, number: '+15550103006')
    other.update!(status: :closed)
    connect_whatsapp(secret)
    expect(response).to have_http_status(:created)

    patch "/api/omni/v1/channels/#{Omni::ChannelConfig.last.id}", params: { name: 'Renamed' }, headers: admin_headers, as: :json
    expect(response).to have_http_status(:ok)
  end

  it 'tells only the installation owner which companies share one' do
    whatsapp_of(other, number: '+15550103007')
    connect('facebook_comments', 'page-own', account: workspace, secret: secret)
    alone = Account.create!(name: 'Alone Demo')
    whatsapp_of(alone, number: '+15550103008', app_secret: 'secret-of-alone')

    get installation_url, headers: owner_headers

    shared = response.parsed_body['workspaces'].to_h { |item| [item['id'], item['shared_meta_app']] }
    expect(shared).to include(other.id => true, workspace.id => true, alone.id => false)
    expect(response.body).not_to include(secret)
  end

  it 'writes no secret to the log of the database' do
    whatsapp_of(other, number: '+15550103009')
    said = []
    listener = ActiveSupport::Notifications.subscribe('sql.active_record') { |*, payload| said << payload[:sql] }
    connect_whatsapp(secret)
    expect_refused
    expect(said.grep(/advisory/)).to be_present
    expect(said.join).not_to include(secret)
  ensure
    ActiveSupport::Notifications.unsubscribe(listener)
  end
end
