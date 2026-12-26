require 'rails_helper'

RSpec.describe RoomChannel do
  include ActiveSupport::Testing::TimeHelpers

  let(:sign_in_key) { OpenSSL::PKey::RSA.generate(2048) }
  let!(:contact_inbox) { create(:contact_inbox) }
  let!(:account) { create(:account) }
  let!(:user) { create(:user, account: account) }

  # A person's subscription needs the sign-in token of their browser (Fonex Omni).
  def token_for(person, ends_at: 15.minutes.from_now)
    JWT.encode({ iss: Omni::OidcConfig.issuer, sub: "sub-#{person.id}", azp: Omni::OidcConfig.client_id, email: person.email,
                 email_verified: true, name: person.name, exp: ends_at.to_i }, sign_in_key, 'RS256', { kid: 'room-spec' })
  end

  def sign_in_with(token)
    keys = JWT::JWK::Set.new({ 'keys' => [JWT::JWK.new(sign_in_key, kid: 'room-spec').export] })
    allow(Omni::JwtVerifier).to receive(:jwks_set).and_return(keys)
    perform :sign_in, token: token
  end

  def subscribe_person(person, token: token_for(person), **changes)
    subscribe({ user_id: person.id, pubsub_token: person.pubsub_token, account_id: account.id }.merge(changes))
    sign_in_with(token) unless subscription.rejected?
  end

  before do
    stub_connection
  end

  it 'subscribes to a stream when pubsub_token is provided' do
    subscribe(pubsub_token: contact_inbox.pubsub_token)
    expect(subscription).to be_confirmed
    expect(subscription).to have_stream_for(contact_inbox.pubsub_token)
  end

  it 'subscribes to a stream when pubsub_token is provided for user' do
    subscribe_person(user)
    expect(subscription).to be_confirmed
    expect(subscription).to have_stream_for(user.pubsub_token)
    expect(subscription).to have_stream_for("account_#{account.id}")
    expect(subscription).to have_stream_for(described_class.account_user_stream(account.id, user.id))
  end

  it 'closes the connection once the user is removed from the account' do
    handlers = {}
    allow(described_class).to receive(:new).and_wrap_original do |original, *args|
      original.call(*args).tap do |channel|
        allow(channel).to receive(:stream_from) { |broadcasting, &handler| handlers[broadcasting] = handler }
      end
    end
    closed_with = nil
    connection.define_singleton_method(:close) { |**options| closed_with = options }

    subscribe_person(user)
    handlers.fetch(described_class.account_user_stream(account.id, user.id)).call({ event: 'account_user.removed' }.to_json)

    expect(closed_with).to eq(reason: 'unauthorized')
  end

  it 'does not subscribe a user to an account they no longer belong to' do
    user.account_users.find_by(account: account).destroy!

    subscribe_person(user)
    expect(subscription).to be_rejected
  end

  describe 'the sign-in token of a person (review 2026-12-26, B20)' do
    it 'is asked for, and nothing is streamed or confirmed before it was checked' do
      subscribe(user_id: user.id, pubsub_token: user.pubsub_token, account_id: account.id)
      expect(transmissions).to eq([{ 'event' => 'room.token_needed', 'data' => {} }])
      expect(subscription).not_to be_confirmed
      expect(subscription.streams).to be_empty

      sign_in_with(token_for(user))
      expect(subscription).to be_confirmed
      expect(subscription.streams).to include(user.pubsub_token)
    end

    it 'opens nothing when it is missing, ended, made up or of somebody else' do
      [nil, 'made-up', token_for(user, ends_at: 1.minute.ago), token_for(create(:user, account: account))].each do |token|
        subscribe_person(user, token: token)
        expect(subscription).to be_rejected
        expect(subscription.streams).to be_empty
      end
      subscribe_person(user, pubsub_token: 'old-key')
      expect(subscription).to be_rejected
      account.suspended!
      subscribe_person(user)
      expect(subscription).to be_rejected
    end

    it 'is checked every minute; a renewed one goes on without a second stream' do
      check, options = described_class.periodic_timers.first
      expect(options).to eq(every: 60.seconds)
      subscribe_person(user)
      streams = subscription.streams.dup

      travel(10.minutes) { sign_in_with(token_for(user)) }
      travel(16.minutes) { subscription.instance_exec(&check) }
      expect(subscription.streams).to eq(streams)

      travel(26.minutes) { subscription.instance_exec(&check) }
      expect(subscription).to be_rejected
      expect(subscription.streams).to be_empty
    end

    it 'lets a tab from before this check read its list again, and tells it nothing else' do
      subscribe(user_id: user.id, pubsub_token: user.pubsub_token, account_id: account.id)
      subscription.instance_exec(&described_class.periodic_timers.first.first)

      expect(transmissions.last).to eq('event' => 'omni.conversation.changed', 'data' => {})
      expect(subscription.streams).to be_empty
    end

    it 'is never in the log, also when a frame fails' do
      log = StringIO.new
      cable_logger = ActionCable::Connection::TaggedLoggerProxy.new(ActiveSupport::TaggedLogging.new(ActiveSupport::Logger.new(log)), tags: [])
      allow(connection).to receive(:logger).and_return(cable_logger)
      connection.define_singleton_method(:rescue_with_handler) { |_error| nil } # The test connection has none.
      token = token_for(user)
      identifier = { channel: 'RoomChannel', user_id: user.id, pubsub_token: user.pubsub_token, account_id: account.id }.to_json
      frame = { 'identifier' => identifier, 'command' => 'message', 'data' => { action: 'sign_in', token: token }.to_json }

      connection.subscriptions.execute_command(frame) # no such subscription: the whole frame is written
      connection.subscriptions.execute_command('command' => 'unsubscribe', 'identifier' => { channel: 'Omni::MonitorChannel', token: token }.to_json)

      expect(log.string).to include('Could not execute command', 'Unsubscribing from channel', '[FILTERED]')
      expect(log.string).not_to include(token.split('.').last, token.split('.').first)
    end

    # Action Cable's test channel never starts timers, so the method itself is called.
    it 'has a timer for people only' do
      timers = lambda do
        allow(subscription).to receive(:start_periodic_timer).and_return(:timer)
        described_class.instance_method(:start_periodic_timers).bind_call(subscription)
        subscription.send(:active_periodic_timers)
      end

      subscribe(pubsub_token: contact_inbox.pubsub_token)
      expect(timers.call).to be_empty
      subscribe_person(user)
      expect(timers.call).to eq([:timer])
    end
  end

  it 'sends the agent their work preferences with presence' do
    user.account_users.find_by(account: account).update!(accepts_calls: false)

    expect { subscribe_person(user) }
      .to have_broadcasted_to(user.pubsub_token).with(
        hash_including(data: hash_including(work_preferences: { 'accepts_conversations' => true, 'accepts_calls' => false }))
      )
  end

  it 'does not send work preferences to a contact' do
    expect { subscribe(pubsub_token: contact_inbox.pubsub_token) }
      .to have_broadcasted_to(contact_inbox.pubsub_token).with(hash_including(data: hash_excluding(:work_preferences)))
  end
end
