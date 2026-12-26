# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# mi-4: a dead token must not lose customers' messages, and a new token must bring the channel back.
RSpec.describe 'Messenger and Instagram channels whose token died' do
  let(:account) { Account.create!(name: 'Dead token') }
  let(:config) { channel_of(page, 'messenger') }
  let(:page) do
    Channel::FacebookPage.create!(account: account, page_id: 'page-dead', user_access_token: 'old',
                                  page_access_token: 'old-page-token-0123456789')
  end
  let(:ig_config) { channel_of(instagram, 'instagram_dm') }
  let(:instagram) do
    Channel::Instagram.create!(account: account, instagram_id: 'ig-dead', access_token: 'old', expires_at: 30.days.from_now)
  end

  before do
    # The mark lives in Redis under the channel's id, which another example can have used.
    Redis::Alfred.with { |conn| conn.keys('*AUTHORIZATION*').each { |key| conn.del(key) } }
    stub_request(:any, %r{/subscribed_apps}).to_return(status: 200, body: { success: true }.to_json, headers: json)
    stub_request(:any, /graph\.(facebook|instagram)\.com/).with { |req| req.uri.path.exclude?('subscribed_apps') }
                                                          .to_return(status: 400, body: dead_token, headers: json)
  end

  def shown(channel_config) = Omni::ChannelSerializer.new.summary(Omni::ChannelConfig.find(channel_config.id))
  def json = { 'Content-Type' => 'application/json' }
  def dead_token = { error: { code: 190, type: 'OAuthException', message: 'Error validating access token' } }.to_json

  def channel_of(channel, kind)
    inbox = Inbox.create!(account: account, name: kind, channel: channel)
    Omni::ChannelConfig.create!(account: account, inbox: inbox, channel_kind: kind, tag: kind, account_proof: 'verified',
                                credentials: { 'app_secret' => 'secret' })
  end

  def customer_writes(mid, sender: 'customer-1')
    body = { messaging: { sender: { id: sender }, recipient: { id: 'page-dead' }, timestamp: 1, message: { mid: mid, text: mid } } }
    Webhooks::FacebookEventsJob.perform_now(body.to_json)
  end

  def instagram_customer_writes(mid)
    Webhooks::InstagramEventsJob.perform_now([{ id: 'ig-dead', time: 1, messaging: [
                                               { sender: { id: 'ig-customer' }, recipient: { id: 'ig-dead' }, timestamp: 1,
                                                 message: { mid: mid, text: mid } }
                                             ] }])
  end

  it 'stores every Messenger message and tells the admins once' do
    config
    %w[a b c].each_with_index { |mid, index| customer_writes(mid, sender: "customer-#{index}") }

    expect(config.inbox.messages.pluck(:content)).to eq(%w[a b c])
    expect(shown(config)).to include(connection_status: 'disconnected', last_error: 'meta_token_refused')
    2.times { Omni::ChannelHealthEvaluator.sweep_all! }
    expect(Omni::AuditLog.alerts.where(account_id: account.id).pluck(:action)).to eq(['channel.health_disconnected'])
  end

  it 'stores Instagram messages of an unknown person when the token is dead' do
    ig_config
    %w[a b].each { |mid| instagram_customer_writes(mid) }

    expect(ig_config.inbox.messages.pluck(:content)).to eq(%w[a b])
    expect(shown(ig_config)).to include(connection_status: 'disconnected')
  end

  it 'comes back with a new Messenger token: subscribed again and able to answer' do
    config
    2.times { page.authorization_error! }
    stub_request(:get, %r{/me\?fields=id}).to_return(status: 200, body: { id: 'page-dead' }.to_json)

    Omni::ChannelProvisioner.new(account: account).update!(config: config, attrs: { page_access_token: 'new' })

    expect(page.reload).not_to be_reauthorization_required
    expect(page.authorization_error_count).to eq(0)
    expect(shown(config)).to include(connection_status: 'connected', last_error: nil)
    expect(a_request(:post, %r{/page-dead/subscribed_apps}).with(headers: { 'Authorization' => 'Bearer new' })).to have_been_made.once
  end

  it 'gives a new Instagram token its own end date' do
    ig_config
    instagram.update_columns(expires_at: 1.day.ago)
    instagram.authorization_error!
    stub_request(:get, %r{/me\?fields=user_id}).to_return(status: 200, body: { user_id: 'ig-dead' }.to_json)

    Omni::ChannelProvisioner.new(account: account).update!(config: ig_config, attrs: { access_token: 'new' })

    expect(instagram.reload.expires_at).to be > 50.days.from_now
    expect(instagram.access_token).to eq('new')
    expect(shown(ig_config)).to include(connection_status: 'connected')
  end

  it 'renews Instagram tokens before their last ten days are over' do
    ig_config
    instagram.update_columns(expires_at: 9.days.from_now, updated_at: 2.days.ago)
    stub_request(:get, %r{graph\.instagram\.com/refresh_access_token})
      .to_return(status: 200, body: { access_token: 'renewed', expires_in: 60.days.to_i }.to_json, headers: json)

    Omni::InstagramTokenRefreshJob.perform_now

    expect(instagram.reload.access_token).to eq('renewed')
    expect(instagram.expires_at).to be > 50.days.from_now
  end

  it 'reports an Instagram token that ran out' do
    ig_config
    instagram.update_columns(expires_at: 1.hour.ago)

    Omni::InstagramTokenRefreshJob.perform_now

    expect(shown(ig_config)).to include(connection_status: 'disconnected', last_error: 'meta_token_refused')
  end
end
