# frozen_string_literal: true

require_relative '../../omni_spec_helper'
require_relative '../../meta_webhook_helper'

# mi-7: nothing arrives from a Page until the app of its token is subscribed to it.
RSpec.describe Omni::MetaPageSubscriber, type: :request do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'Subscribe demo') }
  let(:calls) { [] }
  let(:refuse) { ->(_fields) { false } }

  around { |example| with_modified_env(META_WEBHOOK_BASE_URL: 'https://hooks.example.com') { example.run } }

  before do
    stub_request(:post, %r{graph\.facebook\.com/v[\d.]+/[^/]+/subscribed_apps}).to_return do |request|
      fields = JSON.parse(request.body)['subscribed_fields']
      calls << [request.uri.path[%r{([^/]+)/subscribed_apps}, 1], fields]
      refused = refuse.call(fields)
      { status: refused ? 400 : 200, headers: MetaWebhookHelper::JSON_ANSWER,
        body: (refused ? { error: { code: 200, message: 'no permission' } } : { success: true }).to_json }
    end
  end

  def create(kind, **attrs)
    Omni::ChannelProvisioner.new(account: account).create!(
      kind: kind, attrs: { name: kind, tag: kind, app_secret: 'secret', page_access_token: 'page-token-0123456789', **attrs }
    )
  end

  def webhook_error(config) = Omni::ChannelSerializer.new.detail(config.reload)[:channel_details][:webhook_error]

  it 'subscribes a Page to its comments when the channel is made, and shows how it went' do
    config = create('facebook_comments', page_id: 'page-1')

    expect(calls.map(&:first).uniq).to eq(['page-1'])
    expect(calls.last.last).to include('feed')
    expect(webhook_error(config)).to be_nil
  end

  it 'asks for messages and comments together when both channels of a Page are connected' do
    stub_request(:get, %r{/me\?fields=id}).to_return(status: 200, body: { id: 'page-1' }.to_json)
    create('facebook_comments', page_id: 'page-1')
    messenger = create('messenger', page_id: 'page-1')
    expect(calls.last.last).to include('feed', 'messages', 'messaging_policy_enforcement')

    # Deleting Messenger must not remove the app from the Page.
    Omni::ChannelProvisioner.new(account: account).destroy!(config: messenger)
    perform_enqueued_jobs
    expect(a_request(:delete, /subscribed_apps/)).not_to have_been_made
    expect(calls.last.last).to include('feed')
  end

  context 'when the token has no permission for some fields' do
    let(:refuse) { ->(fields) { fields.include?('business_integrity') } }

    it 'asks for the needed ones alone' do
      config = create('facebook_comments', page_id: 'page-1')

      expect(calls.last.last).to eq(['feed'])
      expect(webhook_error(config)).to be_nil
    end
  end

  context 'when Meta refuses' do
    let(:answers) { [true, true, true] }
    let(:refuse) { ->(_fields) { answers.shift } }

    it 'keeps the channel, says so, and tries again on request' do
      config = create('facebook_comments', page_id: 'page-1')
      expect(webhook_error(config)).to eq('refused')

      expect(described_class.call(config)).to be_nil
      expect(webhook_error(config)).to be_nil
    end
  end

  context 'when another company typed the same Page with the same app' do
    let(:refusing) { { now: true } }
    let(:refuse) { ->(_fields) { refusing[:now] } }

    it 'knows by the accepted subscription whose Page it is, and forgets it with a new Page ID' do
      # Two companies that shared an app before that was refused (Omni::MetaAppSecret) go on working.
      allow(Omni::MetaAppSecret).to receive(:claim!)
      other = Account.create!(name: 'Another company')
      typed = Omni::ChannelProvisioner.new(account: other).create!(
        kind: 'facebook_comments',
        attrs: { name: 'typed', tag: 'typed', page_id: 'page-1', app_secret: 'secret', page_access_token: 'foreign-token-0123456789' }
      )
      refusing[:now] = false
      owner = create('facebook_comments', page_id: 'page-1')
      expect([typed, owner].map { |config| config.reload.account_proof }).to eq([nil, 'verified'])

      post_signed('/api/omni/v1/webhooks/meta/comments', meta_body('page', 'page-1', changes: [page_comment('c-1')]), 'secret')
      expect([texts(typed), texts(owner)]).to eq([[], ['price?']])

      refusing[:now] = true
      Omni::ChannelProvisioner.new(account: account).update!(config: owner, attrs: { page_id: 'page-2' })
      expect(owner.reload.account_proof).to be_nil
    end
  end

  describe 'removing a Messenger channel' do
    before do
      stub_request(:delete, /subscribed_apps/)
        .to_return(status: 200, body: { success: true }.to_json, headers: MetaWebhookHelper::JSON_ANSWER)
    end

    def remove(config)
      Omni::ChannelProvisioner.new(account: config.account).destroy!(config: config)
      perform_enqueued_jobs
    end

    let(:removed) { a_request(:delete, /subscribed_apps/) }
    let(:other) { Account.create!(name: 'Another company') }

    it 'takes the app off the Page when nobody else here uses it' do
      connect('facebook_comments', 'page-1', account: other, secret: 's').update!(account_proof: 'mismatch')
      remove(connect('messenger', 'page-1', account: account, secret: 's'))

      expect(removed).to have_been_made.once
    end

    it 'leaves the Page subscribed for another company that also has it, without using its token' do
      connect('facebook_comments', 'page-1', account: other, secret: 's')
      messenger = connect('messenger', 'page-1', account: account, secret: 's')
      before = calls.size
      remove(messenger)

      expect(removed).not_to have_been_made
      expect(calls.size).to eq(before)
    end
  end

  describe Omni::MetaSubscribeExistingJob do
    it 'subscribes each connected Page once, a few at a time, and is safe to run again' do
      stub_const('Omni::MetaSubscribeExistingJob::PART', 2)
      old = %w[page-1 page-2 page-3].map { |id| connect('messenger', id, account: account, secret: 's') }
      comments = connect('facebook_comments', 'page-4', account: account, secret: 's')
      off = connect('messenger', 'page-5', account: account, secret: 's').tap { |config| config.update!(enabled: false) }
      wrong = connect('messenger', 'page-6', account: account, secret: 's').tap { |config| config.update!(account_proof: 'mismatch') }
      Omni::ChannelConfig.update_all(webhook_state: nil)
      calls.clear

      described_class.perform_now
      expect(calls.map(&:first)).to eq(%w[page-1 page-2])
      perform_enqueued_jobs(only: described_class)
      expect(calls.map(&:first)).to eq(%w[page-1 page-2 page-3 page-4])
      expect(calls.map(&:last)).to all(include('messaging_policy_enforcement', 'business_integrity'))
      expect([*old, comments].map { |config| config.reload.webhook_state }.uniq).to eq(['subscribed'])
      expect([off, wrong].map { |config| config.reload.webhook_state }).to eq([nil, nil])

      perform_enqueued_jobs(only: described_class) { described_class.perform_later }
      expect(calls.size).to eq(4)
    end

    it 'leaves a company that is suspended for a later run' do
      config = connect('messenger', 'page-1', account: account, secret: 's')
      config.update_columns(webhook_state: nil)
      allow(Omni::CompanyStatus).to receive(:active?).and_return(false)
      calls.clear
      described_class.perform_now

      expect(calls).to be_empty
      expect(config.reload.webhook_state).to be_nil
    end
  end

  it 'subscribes the Page behind an Instagram account to its comments' do
    stub_request(:get, %r{/me\?fields=id}).to_return(status: 200, body: { id: 'page-of-ig' }.to_json)
    create('instagram_comments', instagram_id: 'ig-1', access_token: 'page-token-0123456789', page_access_token: nil)

    expect(calls.last).to eq(['page-of-ig', %w[feed messaging_policy_enforcement business_integrity]])
  end

  # mi-14: one Meta app can use one login, so one token has to serve both Instagram channels.
  describe 'an Instagram Login token' do
    let(:asked) { [] }

    before do
      stub_request(:get, %r{graph\.instagram\.com/.*/me}).to_return(status: 200, body: { user_id: 'ig-1' }.to_json,
                                                                    headers: MetaWebhookHelper::JSON_ANSWER)
      stub_request(:post, %r{graph\.instagram\.com/v[\d.]+/ig-1/subscribed_apps}).to_return do |request|
        asked << URI.decode_www_form(request.uri.query)
                    .filter_map { |key, value| value unless key == 'access_token' }.flat_map { |value| value.split(',') }
        { status: 200, body: { success: true }.to_json, headers: MetaWebhookHelper::JSON_ANSWER }
      end
    end

    it 'connects comments and messages of one account, each naming the fields of both' do
      comments = create('instagram_comments', instagram_id: 'ig-1', access_token: 'IGAAdemo0123456789', page_access_token: nil)
      expect(asked.last).to eq(['comments'])
      expect(webhook_error(comments)).to be_nil

      create('instagram_dm', instagram_id: 'ig-1', access_token: 'IGAAdemo0123456789', page_access_token: nil)
      expect(asked.last).to include('comments', 'messages')
      expect(described_class.call(comments)).to be_nil
      expect(asked.last).to include('comments', 'messages')
      expect(calls).to be_empty
    end

    it 'answers and hides comments where that token is taken' do
      reply = stub_request(:post, %r{graph\.instagram\.com/v[\d.]+/c-1/replies}).to_return(status: 200, body: { id: 'r-1' }.to_json)
      direct = stub_request(:post, %r{graph\.instagram\.com/v[\d.]+/ig-1/messages}).to_return(status: 200,
                                                                                              body: { message_id: 'm-1' }.to_json)
      client = Omni::MetaGraphClient.new
      client.reply_to_comment(comment_id: 'c-1', message: 'Hi', platform: 'instagram', access_token: 'IGAAdemo0123456789')
      client.reply_in_dm(account_external_id: 'ig-1', comment_id: 'c-1', message: 'Hi', access_token: 'IGAAdemo0123456789')

      expect([reply, direct]).to all(have_been_requested)
    end
  end

  it 'does not ask Meta for comments while it cannot reach this server' do
    config = with_modified_env(META_WEBHOOK_BASE_URL: 'http://localhost:8088') { create('facebook_comments', page_id: 'page-1') }

    expect(calls).to be_empty
    expect(webhook_error(config)).to eq('address_not_public')
  end

  it 'says nothing about a channel from before that receives, and names one that never did' do
    config = connect('facebook_comments', 'page-1', account: account, secret: 's')
    expect(webhook_error(config)).to eq('not_subscribed')
    config.update_columns(last_inbound_at: Time.current)
    expect(webhook_error(config)).to be_nil
  end
end
