# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Every call to Meta uses one Graph API version (lib/meta_graph.rb).
RSpec.describe MetaGraph do
  let(:account) { create(:account) }

  def configure(version)
    InstallationConfig.where(name: 'META_GRAPH_API_VERSION').first_or_initialize.update!(value: version)
    GlobalConfig.clear_cache
  end

  before { configure('v99.0') }

  # The cache is outside the test transaction.
  after { GlobalConfig.clear_cache }

  it 'versions WhatsApp sends' do
    channel = create(:channel_whatsapp, account: account, provider: 'whatsapp_cloud', validate_provider_config: false,
                                        sync_templates: false)
    path = channel.provider_service.send(:phone_id_path)

    expect(path).to eq("https://graph.facebook.com/v99.0/#{channel.provider_config['phone_number_id']}")
    expect(channel.provider_service.media_url('m1')).to eq('https://graph.facebook.com/v99.0/m1')
  end

  it "versions the Messenger gem's send and subscribe calls" do
    allow(Facebook::Messenger.config.provider).to receive_messages(access_token_for: 'token', app_secret_for: 'secret')
    send_call = stub_request(:post, %r{\Ahttps://graph\.facebook\.com/v99\.0/me/messages}).to_return(
      status: 200, body: { message_id: 'mid' }.to_json, headers: { 'Content-Type' => 'application/json' }
    )
    subscribe_call = stub_request(:post, %r{\Ahttps://graph\.facebook\.com/v99\.0/me/subscribed_apps}).to_return(
      status: 200, body: { success: true }.to_json, headers: { 'Content-Type' => 'application/json' }
    )

    Facebook::Messenger::Bot.deliver({ recipient: { id: '1' }, message: { text: 'hi' } }, page_id: 'p1')
    Facebook::Messenger::Subscriptions.subscribe(access_token: 'token', subscribed_fields: ['messages'])

    expect(send_call).to have_been_requested
    expect(subscribe_call).to have_been_requested
  end

  it 'versions Koala calls' do
    call = stub_request(:get, %r{\Ahttps://graph\.facebook\.com/v99\.0/me}).to_return(
      status: 200, body: { id: '1' }.to_json, headers: { 'Content-Type' => 'application/json' }
    )

    Koala::Facebook::API.new('token').get_object('me')

    expect(call).to have_been_requested
  end

  it 'versions comment moderation, ignoring a version left in OMNI_META_GRAPH_URL' do
    call = stub_request(:delete, 'https://graph.facebook.com/v99.0/c1').to_return(status: 200, body: '{}')

    Omni::MetaGraphClient.new(host: 'https://graph.facebook.com/v22.0').delete_comment(comment_id: 'c1', access_token: 'token')

    expect(call).to have_been_requested
  end
end
