# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../meta_webhook_helper'

# An Instagram Login token ends after 60 days, on the comments channel too.
RSpec.describe 'The Instagram Login token of a comments channel' do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'Comment token demo') }
  let(:other) { Account.create!(name: 'Other company') }
  let(:channel) do
    connect('instagram_comments', 'ig-1', account: account, secret: 's').tap do |config|
      config.update!(credentials: { 'app_secret' => 's', 'access_token' => 'IGAAold' })
    end
  end
  let(:renewal) { stub_request(:get, %r{graph\.instagram\.com/refresh_access_token}) }

  def run = Omni::InstagramTokenRefreshJob.perform_now
  def answer(status, body) = renewal.to_return(status: status, body: body.to_json, headers: MetaWebhookHelper::JSON_ANSWER)

  it 'is the renewed one of the message channel of the same account and company' do
    channel
    connect('instagram_dm', 'ig-1', account: account, secret: 's').inbox.channel.update!(access_token: 'IGAAfresh')
    expect(Omni::InstagramCommentToken.current(channel)).to eq('IGAAfresh')

    answer(200, { access_token: 'x', expires_in: 1 })
    run
    expect(renewal).not_to have_been_requested
  end

  it "is never another company's" do
    channel
    connect('instagram_dm', 'ig-1', account: other, secret: 's').inbox.channel.update!(access_token: 'IGAAforeign')

    expect(Omni::InstagramCommentToken.current(channel)).to eq('IGAAold')
  end

  it 'is renewed by the daily job when it stands alone, and again only in its last ten days' do
    channel
    answer(200, { access_token: 'IGAAnew', expires_in: 60.days.to_i })
    2.times { run }

    expect(renewal.with(query: hash_including('access_token' => 'IGAAold'))).to have_been_requested.once
    expect(channel.reload.credentials).to eq('app_secret' => 's', 'access_token' => 'IGAAnew')
    expect(channel.token_expires_at).to be_within(1.minute).of(60.days.from_now)
  end

  it 'leaves a Page token alone' do
    connect('instagram_comments', 'ig-2', account: account, secret: 's')
    answer(200, { access_token: 'x', expires_in: 1 })
    run

    expect(renewal).not_to have_been_requested
  end

  it 'marks the channel when the token is dead, and not when it is only too young' do
    channel
    answer(400, { error: { code: 100, message: 'too young' } })
    run
    expect(channel.reload.connection_status).to eq('connected')

    answer(400, { error: { code: 190, message: 'expired' } })
    run
    expect(channel.reload).to have_attributes(connection_status: 'disconnected', last_error: 'meta_token_refused')

    stub_request(:post, /subscribed_apps/).to_return(status: 200, body: { success: true }.to_json, headers: MetaWebhookHelper::JSON_ANSWER)
    Omni::ChannelProvisioner.new(account: account).update!(config: channel, attrs: { access_token: 'IGAAtyped' })
    expect(channel.reload).to have_attributes(connection_status: 'connected', last_error: nil, token_expires_at: nil)
  end
end
