# frozen_string_literal: true

require_relative '../../../../omni_spec_helper'
require_relative '../../../../meta_webhook_helper'

# mi-6, mi-7, mi-9, mi-10: what Meta sends reaches the channel it is for, at whichever address it comes.
RSpec.describe 'Addresses for Meta\'s webhooks', type: :request do
  include MetaWebhookHelper

  let(:account) { Account.create!(name: 'Webhook demo') }
  let(:other) { Account.create!(name: 'Another company') }
  let(:comment_address) { '/api/omni/v1/webhooks/meta/comments' }

  def address_of(config) = URI.parse(Omni::ChannelSerializer.new(base_url: 'https://omni.example.test').detail(config)[:webhook_url]).path

  # mi-6
  { 'messenger' => 'page', 'facebook_comments' => 'page', 'instagram_dm' => 'instagram', 'instagram_comments' => 'instagram' }
    .each do |kind, object|
    it "takes a webhook of #{kind} at the address the channel page shows, with the channel's own secret and verify token" do
      config = connect(kind, 'acc-1', account: account, secret: 'own-secret')
      events = case kind
               when 'facebook_comments' then { changes: [page_comment('c-1')] }
               when 'instagram_comments' then { changes: [instagram_comment('c-1')] }
               else { messaging: [page_message('acc-1', 'mid.1', 'price?')] }
               end
      body = meta_body(object, 'acc-1', **events)

      post_signed(address_of(config), body, 'someone-elses-secret')
      expect(texts(config)).to be_empty
      expect(post_signed(address_of(config), body, 'own-secret')).to have_http_status(:ok)
      expect(texts(config)).to eq(['price?'])

      asked = { 'hub.mode' => 'subscribe', 'hub.challenge' => '4711' }
      get address_of(config), params: asked.merge('hub.verify_token' => config.webhook_verify_token)
      expect(response.body).to eq('4711')
      get address_of(config), params: asked.merge('hub.verify_token' => 'guess')
      expect(response.body).not_to include('4711')
    end

    %w[deploy/nginx.server.conf.template dev/nginx/dev.conf].each do |file|
      it "has a way through #{file} for the address of #{kind}" do
        path = address_of(connect(kind, 'acc-1', account: account, secret: 's'))
        locations = Rails.root.join('..', file).read.scan(%r{^\s*location (?:= )?(/\S+) \{}).flatten
        passing = locations.select { |location| path.start_with?(location) }.max_by(&:length)

        expect(['/bot', '/webhooks/instagram', '/api/omni/']).to include(passing)
      end
    end
  end

  it 'says on the channel that no app secret is known, instead of "connected"' do
    config = connect('messenger', 'acc-1', account: account)

    expect(Omni::ChannelSerializer.new.summary(config)).to include(connection_status: 'disconnected', last_error: 'App secret is required')
    with_modified_env(FB_APP_SECRET: 'installation') do
      GlobalConfig.clear_cache
      expect(Omni::ChannelSerializer.new.summary(config)).to include(connection_status: 'connected', last_error: nil)
    end
  end

  it 'does not take a message for another company from a body signed with one\'s own secret' do
    mine = connect('messenger', 'page-mine', account: account, secret: 'my-secret')
    theirs = connect('messenger', 'page-theirs', account: other, secret: 'their-secret')
    their_instagram = connect('instagram_dm', 'ig-theirs', account: other, secret: 'their-secret')
    forged = { object: 'page', entry: [
      { id: 'page-mine', messaging: [page_message('page-mine', 'mid.1'), page_message('page-theirs', 'mid.2')] },
      { id: 'page-theirs', messaging: [page_message('page-theirs', 'mid.3')] }
    ] }
    post_signed('/bot', forged, 'my-secret')
    post_signed('/webhooks/instagram', forged.merge(object: 'instagram').to_json.gsub('page-theirs', 'ig-theirs'), 'my-secret')

    expect(texts(mine)).to eq(['Hello'])
    expect(texts(theirs) + texts(their_instagram)).to be_empty
  end

  it 'refuses more events than Meta ever sends at once, before it looks an account up' do
    connect('messenger', 'page-1', account: account, secret: 'own')
    many = meta_body('page', 'page-1', messaging: Array.new(1001) { |n| page_message('page-1', "mid.#{n}") })

    expect { post_signed('/bot', many, 'own') }.not_to change(Message, :count)
    expect(response).to have_http_status(:bad_request)
    expect(post_signed('/webhooks/instagram', many, 'own')).to have_http_status(:unauthorized)
    expect(post_signed(comment_address, many, 'own')).to have_http_status(:payload_too_large)
  end

  it 'reads the installation\'s secrets once for a batch, and each channel\'s once' do
    configs = [connect('messenger', 'page-1', account: account, secret: 'own'), connect('messenger', 'page-2', account: account)]
    allow(GlobalConfigService).to receive(:load).and_call_original
    allow(Omni::SecretBox).to receive(:decrypt_json).and_call_original
    entries = %w[page-1 page-2].map do |id|
      { id: id, messaging: Array.new(50) { |n| page_message(id, "#{id}.#{n}", from: "customer-#{n}") } }
    end
    json = { object: 'page', entry: entries }.to_json
    with_modified_env(FB_APP_SECRET: 'own') do
      post '/bot', params: json, headers: { 'CONTENT_TYPE' => 'application/json',
                                            'X-Hub-Signature-256' => "sha256=#{OpenSSL::HMAC.hexdigest('SHA256', 'own', json)}" }
    end

    expect(enqueued_jobs.count { |job| job['job_class'] == 'Webhooks::FacebookEventsJob' }).to eq(100)
    expect(GlobalConfigService).to have_received(:load).at_most(4).times
    expect(Omni::SecretBox).to have_received(:decrypt_json).at_most(configs.size).times
  end

  it 'takes what the installation\'s app signed also for a channel with a secret of its own' do
    kinds = { 'messenger' => 'page', 'facebook_comments' => 'page' }
    configs = kinds.keys.map { |kind| connect(kind, 'page-1', account: account, secret: 'typed-for-another-app') }
    with_modified_env(FB_APP_SECRET: 'installation') do
      post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1')], changes: [page_comment('c-1')]),
                  'installation')
    end

    expect(configs.map { |config| texts(config) }).to eq([['Hello'], ['price?']])
  end

  ['/bot', '/webhooks/instagram', '/api/omni/v1/webhooks/meta/comments'].each do |address|
    it "accepts a signed webhook of a Page nobody has connected at #{address}, and takes nothing" do
      connect('messenger', 'page-1', account: account, secret: 'own')
      body = meta_body('page', 'page-gone', messaging: [page_message('page-gone', 'mid.1')])

      expect { post_signed(address, body, 'own') }.not_to change(Message, :count)
      expect(response).to have_http_status(:ok)
      wrong = post_signed(address, meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1')]), 'wrong')
      expect(wrong.status).to be_in([400, 401])
    end
  end

  it 'refuses a wrong signature also for a Page nobody has connected' do
    connect('messenger', 'page-1', account: account, secret: 'own')
    ['/bot', '/webhooks/instagram'].each do |address|
      expect(post_signed(address, meta_body('page', 'page-gone'), 'wrong').status).to be_in([400, 401])
    end
  end

  it 'refuses a webhook without a signature, whoever it is for' do
    ['/bot', '/webhooks/instagram'].each do |address|
      post address, params: meta_body('page', 'page-gone').to_json, headers: { 'CONTENT_TYPE' => 'application/json' }
      expect(response.status).to be_in([400, 401])
    end
  end

  it 'logs a signed event that finds no channel, by ids only' do
    logged = StringIO.new
    connect('messenger', 'page-1', account: account, secret: 'own')
    allow(Rails).to receive(:logger).and_return(ActiveSupport::Logger.new(logged))
    body = { object: 'page', entry: [{ id: 'page-1', messaging: [page_message('page-1', 'mid.1', 'secret words')] },
                                     { id: 'page-gone', messaging: [page_message('page-gone', 'mid.2', 'secret words')] }] }
    post_signed('/bot', body, 'own')

    line = logged.string.lines.grep(/MetaWebhookIntake/).join
    expect(line).to include('page-gone')
    expect(line).not_to match(/page-1|secret words/)
  end

  it 'keeps the message of a channel from before the check, whose token Meta does not confirm' do
    config = connect('messenger', 'page-1', account: account, secret: 'own', proof: nil)
    stub_request(:get, %r{/me\?fields=id}).to_timeout
    post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1')]), 'own')

    expect(texts(config)).to eq(['Hello'])
    expect(config.reload.account_proof).to be_nil
  end

  it 'takes nothing for a channel from before the check whose token opens another Page' do
    config = connect('messenger', 'page-1', account: account, secret: 'own', proof: nil)
    stub_request(:get, %r{/me\?fields=id}).to_return(status: 200, body: { id: 'page-other' }.to_json)
    post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1')]), 'own')

    expect(texts(config)).to be_empty
    expect(config.reload).to have_attributes(account_proof: 'mismatch', last_error: 'meta_wrong_account')
  end

  # mi-7
  ['/bot', '/api/omni/v1/webhooks/meta/comments', '/webhooks/instagram'].each do |address|
    it "takes a message and a comment of one Page body at #{address}" do
      messages = connect('messenger', 'page-both', account: account, secret: 'one-app')
      comments = connect('facebook_comments', 'page-both', account: account, secret: 'one-app')

      events = { messaging: [page_message('page-both', 'mid.1')], changes: [page_comment('c-1')] }
      post_signed(address, meta_body('page', 'page-both', **events), 'one-app')

      expect(response).to have_http_status(:ok)
      expect([texts(messages), texts(comments)]).to eq([['Hello'], ['price?']])
    end
  end

  it 'takes a message and a comment of one Instagram account at the comment address' do
    messages = connect('instagram_dm', 'ig-both', account: account, secret: 'one-app')
    comments = connect('instagram_comments', 'ig-both', account: account, secret: 'one-app')

    post_signed(comment_address, meta_body('instagram', 'ig-both', messaging: [page_message('ig-both', 'mid.1')]), 'one-app')
    post_signed('/webhooks/instagram', meta_body('instagram', 'ig-both', changes: [instagram_comment('c-1')]), 'one-app')

    expect([texts(messages), texts(comments)]).to eq([['Hello'], ['price?']])
  end

  it 'gives a comment to the company whose token opens the Page when two know the same secret' do
    typed = connect('facebook_comments', 'page-both', account: other, secret: 'one-app')
    owner = connect('facebook_comments', 'page-both', account: account, secret: 'one-app')
    owner.update!(account_proof: 'verified')
    post_signed(comment_address, meta_body('page', 'page-both', changes: [page_comment('c-1')]), 'one-app')

    expect([texts(typed), texts(owner)]).to eq([[], ['price?']])
  end

  # mi-9
  it 'answers 200 and keeps both messages around an event the gem does not know' do
    config = connect('messenger', 'page-1', account: account, secret: 'own')
    unknown = { sender: { id: 'customer-1' }, recipient: { id: 'page-1' }, timestamp: 2,
                take_thread_control: { previous_owner_app_id: '1', metadata: 'x' } }
    post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1', 'first'), unknown,
                                                                page_message('page-1', 'mid.2', 'second')]), 'own')

    expect(response).to have_http_status(:ok)
    expect(texts(config)).to eq(%w[first second])
  end

  # mi-10
  it 'stores a message Meta delivers twice once, and the copy of our own answer not at all' do
    config = connect('messenger', 'page-1', account: account, secret: 'own')
    2.times { post_signed('/bot', meta_body('page', 'page-1', messaging: [page_message('page-1', 'mid.1')]), 'own') }
    answer = { account: account, inbox: config.inbox, message_type: :outgoing, content: 'Hi', source_id: 'mid.2' }
    config.inbox.conversations.last.messages.create!(answer)
    echo = { sender: { id: 'page-1' }, recipient: { id: 'customer-1' }, timestamp: 3,
             message: { mid: 'mid.2', text: 'Hi', is_echo: true, app_id: 99 } }
    post_signed('/bot', meta_body('page', 'page-1', messaging: [echo]), 'own')

    expect(texts(config)).to eq(%w[Hello Hi])
  end
end
