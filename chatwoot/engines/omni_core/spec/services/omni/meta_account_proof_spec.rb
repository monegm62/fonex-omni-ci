# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# mi-3: a Page ID is public, so a company must not get a Page by typing it.
RSpec.describe Omni::MetaAccountProof do
  include ActiveJob::TestHelper

  let(:account) { Account.create!(name: 'Page owner') }
  let(:other) { Account.create!(name: 'Other company') }
  let(:page_id) { 'page-proof-1' }

  before do
    allow_any_instance_of(Channel::FacebookPage).to receive(:subscribe).and_return(true)
    allow_any_instance_of(Channel::Instagram).to receive(:subscribe).and_return(true)
    Redis::Alfred.with { |conn| conn.keys('omni:meta_account_proof:*').each { |key| conn.del(key) } }
    stub_request(:get, %r{graph.facebook.com/v[\d.]+/customer-1}).to_return(status: 200, body: { name: 'Mona' }.to_json,
                                                                            headers: { 'Content-Type' => 'application/json' })
  end

  def token_opens(token, id)
    stub_request(:get, %r{graph\.facebook\.com/v[\d.]+/me\?fields=id})
      .with(headers: { 'Authorization' => "Bearer #{token}" }).to_return(status: 200, body: { id: id }.to_json)
  end

  def token_dead(token)
    stub_request(:get, %r{graph\.facebook\.com/v[\d.]+/me\?fields=id})
      .with(headers: { 'Authorization' => "Bearer #{token}" })
      .to_return(status: 400, body: { error: { code: 190, message: 'expired' } }.to_json)
  end

  def create!(company, token, tag: 'fb')
    Omni::ChannelProvisioner.new(account: company).create!(
      kind: 'messenger', attrs: { name: 'FB', tag: tag, page_id: page_id, page_access_token: token }
    )
  end

  # A channel as it was connected before the check: nothing was asked.
  def connected_before(company, token, tag: 'fb')
    page = Channel::FacebookPage.new(account: company, page_id: page_id, page_access_token: token, user_access_token: token)
    page.save!(validate: false)
    inbox = Inbox.create!(account: company, name: 'FB', channel: page)
    Omni::ChannelConfig.create!(account: company, inbox: inbox, channel_kind: 'messenger', tag: tag, external_account_id: page_id)
  end

  def customer_writes(mid = 'mid.1')
    body = { messaging: { sender: { id: 'customer-1' }, recipient: { id: page_id }, timestamp: 1, message: { mid: mid, text: 'Hello' } } }
    Webhooks::FacebookEventsJob.perform_now(body.to_json)
  end

  def refused(code)
    raise_error(Omni::ChannelProvisioner::ProvisionError) { |error| expect(error.code).to eq(code) }
  end

  it 'connects a Page only with a token of that Page' do
    token_opens('own', page_id)
    token_opens('foreign', 'another-page')
    token_dead('dead')

    expect { create!(other, 'foreign') }.to refused('meta_wrong_account')
    expect { create!(other, 'dead') }.to refused('meta_token_refused')
    expect(Channel::FacebookPage.where(page_id: page_id)).to be_empty
    expect(create!(account, 'own')).to have_attributes(account_proof: 'verified')
  end

  it 'refuses a new token of another Page and keeps the old one' do
    token_opens('own', page_id)
    token_opens('foreign', 'another-page')
    config = create!(account, 'own')

    expect { Omni::ChannelProvisioner.new(account: account).update!(config: config, attrs: { page_access_token: 'foreign' }) }
      .to refused('meta_wrong_account')
    expect(config.inbox.channel.reload.page_access_token).to eq('own')
  end

  it 'does not move a channel to another Page by typing its id' do
    token_opens('own', page_id)
    config = create!(account, 'own')

    Omni::ChannelProvisioner.new(account: account).update!(config: config, attrs: { page_id: 'someone-elses' })

    expect(config.reload.external_account_id).to eq(page_id)
  end

  it 'refuses a Page another company has connected, with a real token too' do
    token_opens('own', page_id)
    create!(account, 'own')

    expect { create!(other, 'own') }.to refused('meta_page_taken')
    expect(Channel::FacebookPage.where(page_id: page_id).pluck(:account_id)).to eq([account.id])
  end

  it 'lets the owner in when another company only typed the id before' do
    token_opens('own', page_id)
    token_opens('foreign', 'another-page')
    typed = connected_before(other, 'foreign')

    expect(create!(account, 'own')).to be_persisted
    expect(typed.reload).to have_attributes(account_proof: 'mismatch', connection_status: 'disconnected')
  end

  describe 'a Page whose old company has a dead token' do
    let(:old) { create!(other, 'was-good') }

    before do
      Redis::Alfred.with { |conn| conn.keys('*AUTHORIZATION*').each { |key| conn.del(key) } }
      token_opens('own', page_id)
      token_opens('was-good', page_id)
      old
    end

    it 'goes to the new company only after the old one was told for a day' do
      token_dead('was-good')
      expect { create!(account, 'own') }.to refused('meta_page_taken')
      Omni::ChannelHealthEvaluator.sweep_all!
      travel_to(23.hours.from_now) { expect { create!(account, 'own') }.to refused('meta_page_taken') }

      travel_to(25.hours.from_now) { expect(create!(account, 'own')).to be_persisted }
      expect(old.reload).to have_attributes(account_proof: 'mismatch', connection_status: 'disconnected', last_error: 'meta_token_refused')
      expect(Omni::AuditLog.where(account_id: other.id, action: 'channel.page_released').count).to eq(1)

      # It cannot come back while the Page is another company's.
      token_opens('new-token', page_id)
      expect { Omni::ChannelProvisioner.new(account: other).update!(config: old, attrs: { page_access_token: 'new-token' }) }
        .to refused('meta_page_taken')
    end

    it 'stays while the token works, or while Meta does not answer' do
      old.update_columns(health_alerted_status: 'disconnected', health_alerted_at: 3.days.ago)
      expect { create!(account, 'own') }.to refused('meta_page_taken')
      stub_request(:get, %r{/me\?fields=id}).with(headers: { 'Authorization' => 'Bearer was-good' }).to_timeout
      expect { create!(account, 'own') }.to refused('meta_page_taken')
      expect(old.reload.account_proof).to eq('verified')
    end

    it 'stays when the new channel is not saved after all' do
      token_dead('was-good')
      old.update_columns(health_alerted_status: 'disconnected', health_alerted_at: 3.days.ago)

      expect { create!(account, 'own', tag: 'not a tag') }.to raise_error(ActiveRecord::RecordInvalid)
      expect(old.reload.account_proof).to eq('verified')
    end

    it 'is asked about before the transaction, not inside it' do
      open_transactions = ActiveRecord::Base.connection.open_transactions
      inside = []
      stub_request(:get, %r{/me\?fields=id}).with(headers: { 'Authorization' => 'Bearer was-good' }).to_return do
        inside << (ActiveRecord::Base.connection.open_transactions - open_transactions)
        { status: 200, body: { id: page_id }.to_json }
      end
      expect { create!(account, 'own') }.to refused('meta_page_taken')
      expect(inside).to eq([0])
    end
  end

  it 'gives a message of a Page kept twice to the company whose token opens it' do
    token_opens('own', page_id)
    token_opens('foreign', 'another-page')
    intruder = connected_before(other, 'foreign')
    owner = connected_before(account, 'own')

    customer_writes

    expect(owner.inbox.messages.pluck(:content)).to eq(['Hello'])
    expect(intruder.inbox.messages).to be_empty
    expect(intruder.reload).to have_attributes(connection_status: 'disconnected', last_error: described_class::WRONG_ACCOUNT)
  end

  it 'keeps a channel connected before working when Meta cannot confirm it' do
    token_dead('own')
    owner = connected_before(account, 'own')

    customer_writes

    expect(owner.inbox.messages.count).to eq(1)
    expect(owner.reload.account_proof).to be_nil
  end

  describe 'two channels of one Page that nobody proved yet' do
    let!(:channels) { [connected_before(other, 'foreign'), connected_before(account, 'own')] }

    def stored = channels.map { |config| config.inbox.messages.count }

    it 'waits with the message while Meta does not answer, and gives it to the owner afterwards' do
      silent = stub_request(:get, %r{/me\?fields=id}).to_timeout
      assert_enqueued_with(job: Webhooks::FacebookEventsJob) { customer_writes }
      expect(stored).to eq([0, 0])

      remove_request_stub(silent)
      token_opens('own', page_id)
      token_opens('foreign', 'another-page')
      travel_to(described_class::Unproven::RETRY_WAIT.from_now) { perform_enqueued_jobs(only: Webhooks::FacebookEventsJob) }
      expect(stored).to eq([0, 1])
    end

    it 'waits with the message while another worker is still asking' do
      channels.each { |config| Redis::Alfred.set("omni:meta_account_proof:#{config.id}", 1, ex: 60) }

      assert_enqueued_with(job: Webhooks::FacebookEventsJob) { customer_writes }
      expect(stored).to eq([0, 0])
    end

    it 'tries for longer than it waits before asking Meta again' do
      expect(described_class::Unproven::RETRY_WAIT * (described_class::Unproven::ATTEMPTS - 1)).to be > described_class::ASK_AGAIN_AFTER
    end
  end

  it 'answers with the token of the message\'s own channel, not of the newest one' do
    first = connected_before(account, 'own')
    connected_before(other, 'foreign')
    person = ContactInboxWithContactBuilder.new(source_id: 'customer-1', inbox: first.inbox, contact_attributes: { name: 'Mona' }).perform
    in_inbox = { account: account, inbox: first.inbox }
    conversation = Conversation.create!(**in_inbox, contact: person.contact, contact_inbox: person)
    conversation.messages.create!(**in_inbox, message_type: :incoming, content: 'Hi', sender: person.contact)
    reply = conversation.messages.create!(**in_inbox, message_type: :outgoing, content: 'Welcome')
    sent = stub_request(:post, %r{graph\.facebook\.com/v[\d.]+/me/messages})
           .with(query: hash_including('access_token' => 'own')).to_return(status: 200, body: { message_id: 'm.1' }.to_json)

    Facebook::SendOnFacebookService.new(message: reply).perform

    expect(sent).to have_been_requested.once
    expect(reply.reload.source_id).to eq('m.1')
  end

  describe Omni::MetaTokenSecret do
    let(:page) { connected_before(account, 'own').tap { |config| config.update!(credentials: { 'app_secret' => 'typed' }) }.inbox.channel }

    def proof(secret) = OpenSSL::HMAC.hexdigest('SHA256', secret, 'own')
    def secret_of_token = described_class.for(page)

    before do
      Redis::Alfred.with { |conn| conn.keys('omni:meta_token_secret:*').each { |key| conn.del(key) } }
      allow(GlobalConfigService).to receive(:load).and_call_original
      allow(GlobalConfigService).to receive(:load).with('FB_APP_SECRET', anything).and_return('installation')
    end

    it 'uses the secret of the app the token belongs to, and asks Meta once' do
      asked = stub_request(:get, /appsecret_proof=#{proof('typed')}/)
              .to_return(status: 400, body: { error: { code: 100, message: 'Invalid appsecret_proof' } }.to_json)

      expect(Array.new(2) { secret_of_token }).to eq(%w[installation installation])
      expect(asked).to have_been_requested.once
    end

    it 'prefers the channel\'s own secret, also while Meta does not answer' do
      stub_request(:get, /appsecret_proof=/).to_timeout
      expect(secret_of_token).to eq('typed')
      expect(a_request(:get, /appsecret_proof=/)).to have_been_made.once
      stub_request(:get, /appsecret_proof=#{proof('typed')}/).to_return(status: 200, body: { id: page_id }.to_json)
      expect(secret_of_token).to eq('typed')
    end
  end

  it 'asks who an Instagram token belongs to' do
    stub_request(:get, %r{graph\.instagram\.com/v[\d.]+/me\?fields=user_id}).to_return(status: 200, body: { user_id: 'ig-7' }.to_json)
    provisioner = Omni::ChannelProvisioner.new(account: account)
    attrs = { name: 'IG', tag: 'ig', access_token: 'tok' }

    expect { provisioner.create!(kind: 'instagram_dm', attrs: attrs.merge(instagram_id: 'ig-8')) }.to refused('meta_wrong_account')
    expect(provisioner.create!(kind: 'instagram_dm', attrs: attrs.merge(instagram_id: 'ig-7'))).to be_persisted
  end
end
