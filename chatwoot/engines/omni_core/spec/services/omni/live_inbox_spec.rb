# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Speed review 2026-12-26, findings 2 and 4: 200 agents of one company must not each ask for the list after an event.
RSpec.describe Omni::LiveInbox do
  include ActiveJob::TestHelper

  let(:account) { Account.create!(name: 'Acme Live') }
  let(:inbox) { create(:inbox, account: account) }
  let(:agent) { member!('agent') }
  let(:colleague) { member!('agent') }
  let(:supervisor) { member!('supervisor') }
  let(:conversation) { create(:conversation, account: account, inbox: inbox, assignee: agent) }
  let(:sent) { [] }
  let(:people) { [agent, colleague, supervisor] }

  before do
    people
    conversation
    allow(ActionCable.server).to receive(:broadcast) do |stream, text, **|
      sent << [stream, (text.is_a?(String) ? JSON.parse(text) : text.deep_stringify_keys)]
    end
  end

  def member!(role)
    create(:user, account: account, role: :agent).tap do |user|
      Omni::WorkspaceMembership.create!(account: account, user: user, role: role)
      InboxMember.create!(inbox: inbox, user: user)
    end
  end

  def live(&)
    sent.clear
    perform_enqueued_jobs(only: ActionCableBroadcastJob, &)
  end

  def heard_by_people(event) = sent.select { |_, frame| frame['event'] == event }.map(&:first) & User.pluck(:pubsub_token)
  def got(user, event) = sent.filter_map { |stream, frame| frame['data'] if stream == user.pubsub_token && frame['event'] == event }

  def shown(message)
    Omni::InboxSerializer.new(account: account, user: nil, role: nil).serialize_message(message.reload).as_json
  end

  def write(conv = conversation, **extra)
    create(:message, account: account, inbox: conv.inbox, conversation: conv, message_type: :incoming, sender: conv.contact,
                     content: 'Where is my order?', **extra)
  end

  def listed(user, **params)
    result = Omni::InboxQueryService.new(account: account, user: user, role: 'agent', params: { scope: 'all', **params }).execute
    [Omni::InboxRows.new(account: account).call(result[:conversations], read_us: 1), result[:meta]]
  end

  it 'sends the same row the list request would answer, and the message as the open chat shows it' do
    message = nil
    live { message = write }

    data = got(colleague, 'message.created').sole
    row = listed(colleague).first.sole
    expect(data['row'].except('read_us')).to eq(row.except(:read_us).as_json)
    expect(data['row']).to include('unread_count' => 1, 'waiting_since' => be_present)
    expect(data['message']).to eq(shown(message))
    expect(data).to include('message_type' => 0, 'content' => 'Where is my order?', 'conversation_id' => conversation.display_id)
    expect(data['sender']).to eq('name' => conversation.contact.name)
  end

  it 'writes the JSON of an event once, for however many people' do
    allow(ActiveSupport::JSON).to receive(:encode).and_call_original
    ActionCableBroadcastJob.perform_now(people.map(&:pubsub_token), 'omni.conversation.typing', { account_id: account.id, id: 1 })

    expect(sent.map(&:first)).to match_array(people.map(&:pubsub_token))
    expect(ActiveSupport::JSON).to have_received(:encode).once
  end

  it 'publishes to all of them in one journey to Redis, on the streams a browser listens to' do
    config = Struct.new(:cable).new({ url: ENV.fetch('REDIS_URL'), channel_prefix: 'spec' })
    adapter = ActionCable::SubscriptionAdapter::Redis.new(Struct.new(:config, :mutex, :logger).new(config, Monitor.new, Rails.logger))
    published = []
    pipe = double.tap { |redis| allow(redis).to receive(:publish) { |*args| published << args } }
    connection = double.tap { |redis| allow(redis).to receive(:pipelined).and_yield(pipe) }
    allow(adapter).to receive(:redis_connection_for_broadcasts).and_return(connection)
    adapter.broadcast_many(%w[a b], '{}')

    expect(published).to eq([['spec:a', '{}'], ['spec:b', '{}']])
    expect(connection).to have_received(:pipelined).once
  end

  it 'sends people nothing the web app does not hear, and the assignment only once' do
    live { conversation.update!(assignee: colleague) }

    expect(sent.map { |_, frame| frame['event'] }.uniq).to eq(['conversation.updated'])
    expect(got(supervisor, 'conversation.updated').sole.keys).to contain_exactly('account_id', 'id', 'row', 'change')
  end

  it "keeps Chatwoot's payload for a customer's session, without a row or a change" do
    api = create(:inbox, account: account, channel: create(:channel_api, account: account))
    InboxMember.create!(inbox: api, user: agent)
    chat = create(:conversation, account: account, inbox: api, contact_inbox: create(:contact_inbox, inbox: api))
    message = nil
    live do
      message = write(chat)
      chat.update!(priority: 'high', assignee: agent)
    end
    frames = sent.select { |stream, _| stream == chat.contact_inbox.pubsub_token }.map(&:last)

    expect(frames.find { |frame| frame['event'] == 'message.created' }['data']).to include('id' => message.id, 'conversation' => be_present)
    expect(frames.flat_map { |frame| frame['data'].keys }).not_to include('row', 'change', 'omni_change', 'message')
    expect(got(agent, 'message.created').sole).to include('row')
  end

  describe 'delivered and read ticks' do
    def look(user, conv = conversation, tab = 'a') = Omni::ChatViewers.add(conv.id, user.id, tab)
    def tick(message, status) = live { message.update!(status: status) }
    def heard = heard_by_people('message.updated')

    let(:answer) { create(:message, account: account, inbox: inbox, conversation: conversation, message_type: :outgoing, sender: agent) }

    it 'go to the assignee and the supervisor who have the chat open, and to nobody else' do
      answer
      [agent, supervisor].each { |user| look(user) }
      look(colleague, create(:conversation, account: account, inbox: inbox))
      tick(answer, :delivered)

      expect(heard).to contain_exactly(agent.pubsub_token, supervisor.pubsub_token)
      expect(got(agent, 'message.updated').sole).to include('id' => answer.id, 'status' => 'delivered')
    end

    it 'reach nobody while nobody looks, only the customer, and are right for who opens the chat later' do
      answer
      tick(answer, :read)
      expect(heard).to be_empty
      expect(sent.map(&:first)).to eq([conversation.contact_inbox.pubsub_token])
      expect(shown(answer)['status']).to eq('read')
    end

    it 'stay on in one tab when the other is closed, and end when the browser says nothing any more' do
      look(agent, conversation, 'a')
      look(agent, conversation, 'b')
      Omni::ChatViewers.remove(conversation.id, agent.id, 'a')
      expect(Omni::ChatViewers.tokens(conversation.id)).to eq([agent.pubsub_token])
      travel_to(3.minutes.from_now) { expect(Omni::ChatViewers.tokens(conversation.id)).to eq([]) }
    end

    it 'never reach a person who may not open the chat, whatever their browser says' do
      answer
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(filter_by_assigned_workgroup: true)
      [agent, colleague].each { |user| look(user) }
      tick(answer, :delivered)

      expect(heard).to eq([agent.pubsub_token])
    end

    it 'reach a Collaborator who has it open as the note without content' do
      collaborator = member!('collaborator')
      group = Omni::WorkgroupManager.new(account: account).create!(
        attrs: { name: 'Live', priority: 1, inbox_ids: [inbox.id], member_ids: [collaborator.id] }
      )
      conversation.reload.update!(team_id: group.chatwoot_team_id)
      answer
      tick(answer, :delivered)
      expect(got(collaborator, 'omni.conversation.changed')).to be_empty
      look(collaborator)
      tick(answer, :read)

      expect(got(collaborator, 'omni.conversation.changed').sole)
        .to eq('account_id' => account.id, 'conversation_id' => conversation.display_id, 'open_only' => true)
    end
  end

  describe 'how the counters move' do
    def change_for(user) = got(user, 'conversation.updated').filter_map { |data| data['change'] }

    it 'says the state before the whole commit, not before its last save' do
      live do
        Conversation.transaction do
          conversation.update!(assignee: colleague)
          conversation.update!(status: :resolved)
        end
      end
      change = change_for(agent).sole

      expect(change['was']).to include('status' => 'open', 'assignee_id' => agent.id)
      expect(change['now']).to include('status' => 'resolved', 'assignee_id' => colleague.id)
    end

    it 'says nothing when no counter moves' do
      live { conversation.update!(priority: 'high') }
      expect(got(agent, 'conversation.updated').sole).not_to have_key('change')
    end

    it 'forgets a change that was rolled back' do
      Conversation.transaction do
        conversation.update!(status: :resolved)
        raise ActiveRecord::Rollback
      end
      conversation.reload
      live { conversation.update!(assignee: colleague) }
      expect(change_for(agent).sole['was']).to include('status' => 'open', 'assignee_id' => agent.id)
    end

    it 'counts a new conversation as new' do
      live { create(:conversation, account: account, inbox: inbox) }
      expect(got(agent, 'conversation.created').sole['change']).to include('was' => nil, 'now' => hash_including('status' => 'open'))
    end

    it 'gives a new conversation the time it was made, so the row of its first message stays the newer one' do
      made = nil
      live do
        made = create(:conversation, account: account, inbox: inbox)
        write(made)
      end
      created = got(agent, 'conversation.created').sole['row']
      message = got(agent, 'message.created').sole['row']
      expect(created['read_us']).to eq(Omni::InboxRows.micros(made.reload.created_at))
      expect(message['read_us']).to be > created['read_us']
      expect(message['last_message']).to include('content' => 'Where is my order?')
    end

    it 'carries labels, for the label filter' do
      live { conversation.update!(label_list: %w[vip]) }
      expect(change_for(agent).sole).to include('was' => hash_including('labels' => []), 'now' => hash_including('labels' => ['vip']))
    end

    it 'is a new conversation for people a transfer lets in, with the limit by workgroup' do
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(filter_by_assigned_workgroup: true)
      group = Omni::WorkgroupManager.new(account: account).create!(
        attrs: { name: 'Second', priority: 1, inbox_ids: [inbox.id], member_ids: [colleague.id] }
      )
      admin = create(:user, account: account, role: :administrator)
      live { conversation.reload.update!(team_id: group.chatwoot_team_id) }

      expect(change_for(colleague).sole['was']).to be_nil
      expect(change_for(admin).sole['was']).to include('status' => 'open', 'assignee_id' => agent.id)
      expect(got(supervisor, 'conversation.updated')).to be_empty
    end
  end

  it 'takes the unread mark away for everybody when the assignee has read the chat' do
    write
    live { Omni::InboxActionService.new(account: account, user: agent, role: 'agent').mark_read!(conversation) }

    expect(got(colleague, 'omni.inbox.row').sole['row']).to include('id' => conversation.id, 'unread_count' => 0)
  end

  it 'sends the row again when its SLA clock changed' do
    clock = Omni::SlaConversation.create!(account_id: account.id, conversation_id: conversation.id, cycle_started_at: Time.current)
    live { clock.update!(kind: 'first_response', due_at: 5.minutes.from_now) }
    expect(got(agent, 'omni.inbox.row').size).to eq(1)
    live { clock.touch }
    expect(sent).to be_empty
  end

  describe 'the counters of the list request' do
    def counts(user, **) = listed(user, **).last[:scope_counts]

    it 'shares the numbers of the company for some seconds, and never a number of one person' do
      expect(counts(agent)).to include(all: 1, my_assigned: 1, all_assigned: 1)
      create(:conversation, account: account, inbox: inbox, assignee: colleague)

      expect(counts(colleague)).to include(all: 1, all_assigned: 1, my_assigned: 1)
      expect(counts(supervisor)).to include(my_assigned: 0)
      Redis::Alfred.scan_each(match: '*inbox_counts*') { |key| Redis::Alfred.delete(key.to_s.sub(/\A.*(?=omni:inbox_counts)/, '')) }
      expect(counts(agent)).to include(all: 2, all_assigned: 2, my_assigned: 1)
    end

    it 'does not share between people who see other channels' do
      counts(agent)
      outsider = create(:user, account: account, role: :agent)
      Omni::WorkspaceMembership.create!(account: account, user: outsider, role: 'agent')
      expect(counts(outsider)).to include(all: 0, all_assigned: 0)
    end

    it 'does not share at all with the limit by workgroup, where everybody also sees their own' do
      Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(filter_by_assigned_workgroup: true)
      expect(counts(agent)).to include(all: 1)
      expect(counts(colleague)).to include(all: 0)
    end

    it 'says when it was counted' do
      first = listed(agent).last
      second = listed(agent).last
      expect(second[:counted_us]).to eq(first[:counted_us])
      expect(second[:listed_us]).to be > first[:listed_us]
    end
  end

  describe RoomChannel, type: :channel do
    before do
      stub_connection
      allow(ActionCable.server).to receive(:broadcast).and_call_original
    end

    def join(**extra)
      subscribe(user_id: agent.id, pubsub_token: agent.pubsub_token, account_id: account.id, **extra)
      perform :sign_in, token: OmniJwtTestHelper.build_token('sub' => "sub-#{agent.id}", 'email' => agent.email, 'name' => agent.name)
    end

    it 'passes an event on as it came, in the frame Rails would have written' do
      join
      frames = []
      socket = double.tap { |ws| allow(ws).to receive(:transmit) { |text| frames << text } }
      connection.define_singleton_method(:websocket) { socket }
      event = { event: 'message.created', data: { content: %(He said "hi" <b>\u2028) } }
      subscription.send(:worker_pool_stream_handler, 'x', nil).call(ActiveSupport::JSON.encode(event))

      expect(JSON.parse(frames.sole)).to eq({ identifier: subscription.instance_variable_get(:@identifier), message: event }.as_json)
    end

    it 'remembers the open chat of a tab until another one is opened or the tab closes' do
      join
      second = create(:conversation, account: account, inbox: inbox)
      perform :look, conversation_id: conversation.id
      expect(Omni::ChatViewers.tokens(conversation.id)).to eq([agent.pubsub_token])
      perform :look, conversation_id: second.id
      expect(Omni::ChatViewers.tokens(conversation.id)).to eq([])
      expect(Omni::ChatViewers.tokens(second.id)).to eq([agent.pubsub_token])
      unsubscribe
      expect(Omni::ChatViewers.tokens(second.id)).to eq([])
    end

    it 'listens to nobody before the sign-in, and not to a visitor' do
      subscribe(user_id: agent.id, pubsub_token: agent.pubsub_token, account_id: account.id)
      perform :look, conversation_id: conversation.id
      expect(Omni::ChatViewers.tokens(conversation.id)).to eq([])

      subscribe(pubsub_token: conversation.contact_inbox.pubsub_token)
      perform :look, conversation_id: conversation.id
      expect(Omni::ChatViewers.tokens(conversation.id)).to eq([])
    end

    it "carries only the person's own state where a tab asks for that" do
      join(only: 'state')
      expect(subscription).to have_stream_from(described_class.own_state_stream(agent.pubsub_token))
      expect(subscription).not_to have_stream_from(agent.pubsub_token)
      expect(subscription).not_to have_stream_from("account_#{account.id}")
      expect(subscription).to have_stream_from(described_class.account_user_stream(account.id, agent.id))
    end
  end
end
