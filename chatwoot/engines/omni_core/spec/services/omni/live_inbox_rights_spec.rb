# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Review of the live inbox, 26 December 2026: what a person may see is decided when the event is sent, and a
# change of rights reaches the open list.
RSpec.describe Omni::LiveInbox do
  include ActiveJob::TestHelper

  let(:account) { Account.create!(name: 'Acme Rights') }
  let(:inbox) { create(:inbox, account: account) }
  let(:sales) { member! }
  let(:support) { member! }
  let(:admin) { create(:user, account: account, role: :administrator) }
  let(:sales_group) { group!('Sales', sales) }
  let(:support_group) { group!('Support', support) }
  let(:conversation) { create(:conversation, account: account, inbox: inbox) }
  let(:sent) { [] }

  before do
    [sales_group, support_group, admin]
    conversation.reload.update!(team_id: sales_group.chatwoot_team_id, assignee: nil)
    allow(ActionCable.server).to receive(:broadcast) do |stream, text, **|
      sent << [stream, (text.is_a?(String) ? JSON.parse(text) : text.deep_stringify_keys)]
    end
    settle
  end

  # Everything the preparation started has been said.
  def settle
    deliver_notes
    clear_enqueued_jobs
  end

  def member!
    create(:user, account: account, role: :agent).tap do |user|
      Omni::WorkspaceMembership.create!(account: account, user: user, role: 'agent')
      InboxMember.create!(inbox: inbox, user: user)
    end
  end

  def group!(name, *people)
    Omni::WorkgroupManager.new(account: account).create!(
      attrs: { name: name, priority: 1, inbox_ids: [inbox.id], member_ids: people.map(&:id) }
    )
  end

  def limit!(on: true)
    Omni::WorkspaceSetting.find_or_create_by!(account_id: account.id).update!(filter_by_assigned_workgroup: on)
  end

  def deliver(event = nil)
    sent.clear
    perform_enqueued_jobs(only: ->(job) { job['job_class'] == 'ActionCableBroadcastJob' && (event.nil? || job['arguments'][1] == event) })
  end

  def deliver_notes
    sent.clear
    perform_enqueued_jobs(only: Omni::ListReloadNoteJob)
    sent.select { |_, frame| frame['event'] == 'omni.conversation.changed' }
  end

  def got(user, event) = sent.filter_map { |stream, frame| frame['data'] if stream == user.pubsub_token && frame['event'] == event }

  def move_to_support!
    conversation.update!(team_id: support_group.chatwoot_team_id)
  end

  describe 'a chat that moves to another workgroup while its event waits in the queue (M1)' do
    before do
      limit!
      settle
    end

    it 'shows the former workgroup neither the message nor the row with what was written there since' do
      create(:message, account: account, inbox: inbox, conversation: conversation, message_type: :incoming, content: 'Where is it?')
      move_to_support!
      create(:message, account: account, inbox: inbox, conversation: conversation, message_type: :outgoing, private: true,
                       content: 'Secret note')
      deliver('message.created')

      expect(got(sales, 'message.created')).to be_empty
      expect(got(admin, 'message.created').size).to eq(2)
      expect(sent.select { |stream, _| stream == sales.pubsub_token }.to_json).not_to include('Secret note', 'Where is it?')
    end

    it 'shows the former workgroup no row of a changed conversation' do
      conversation.update!(priority: 'high')
      move_to_support!
      deliver('conversation.updated')

      expect(got(sales, 'conversation.updated')).to be_empty
      expect(got(support, 'conversation.updated')).not_to be_empty
    end

    it 'gives no row to a person who was taken out of the channel meanwhile' do
      limit!(on: false)
      conversation.update!(priority: 'high')
      InboxMember.find_by!(inbox: inbox, user: sales).destroy!
      deliver('conversation.updated')

      expect(got(sales, 'conversation.updated')).to be_empty
      expect(got(support, 'conversation.updated')).not_to be_empty
    end
  end

  it 'says when a person lost a conversation, so an older copy cannot bring it back (M3)' do
    limit!
    settle
    before = Omni::InboxRows.micros(Time.current)
    move_to_support!
    deliver('omni.conversation.changed')

    note = got(sales, 'omni.conversation.changed').first
    expect(note.keys).to contain_exactly('account_id', 'conversation_id', 'at')
    expect(note['at']).to be > before
  end

  describe 'a change of rights (S1)' do
    it 'asks the person to read the list again, without any content' do
      InboxMember.find_by!(inbox: inbox, user: sales).destroy!
      note = { 'event' => 'omni.conversation.changed', 'data' => { 'account_id' => account.id } }
      expect(deliver_notes).to eq([[sales.pubsub_token, note]])

      Omni::WorkgroupMember.find_by!(workgroup: support_group, user: support).destroy!
      expect(deliver_notes.map(&:first)).to eq([support.pubsub_token])
    end

    it 'says it once to a person who loses twenty channels' do
      20.times { InboxMember.create!(inbox: create(:inbox, account: account), user: sales) }
      settle
      InboxMember.where(user: sales).destroy_all

      expect(deliver_notes.size).to eq(1)
    end

    it 'hears a change that comes while the note is on its way' do
      InboxMember.create!(inbox: create(:inbox, account: account), user: sales)
      expect(deliver_notes.size).to eq(1)
      InboxMember.create!(inbox: create(:inbox, account: account), user: sales)
      expect(deliver_notes.size).to eq(1)
    end

    it 'asks everybody once when the limit by workgroup is switched' do
      limit!
      expect(deliver_notes.map(&:first)).to contain_exactly(sales.pubsub_token, support.pubsub_token, admin.pubsub_token)
      Omni::WorkspaceSetting.find_by!(account_id: account.id).update!(show_metadata: false)
      expect(deliver_notes).to be_empty
    end
  end

  it 'asks everybody once when a removed member leaves many chats behind, and counts anew (S2)' do
    membership = Omni::WorkspaceMembership.find_by!(account: account, user: sales)
    Omni::WorkspaceMembership.create!(account: account, user: admin, role: 'admin')
    # No workgroup routes this channel, so no queue takes the chats back one by one.
    mail = create(:inbox, account: account)
    [sales, support].each { |user| InboxMember.create!(inbox: mail, user: user) }
    5.times { create(:conversation, account: account, inbox: mail, assignee: sales) }
    count = lambda do
      Omni::InboxQueryService.new(account: account, user: support, role: 'agent', params: { scope: 'all' })
                             .execute.dig(:meta, :scope_counts, :unassigned)
    end
    before = count.call
    settle
    Omni::MemberActions.new(account: account, actor: admin).remove_member!(membership)

    notes = deliver_notes
    expect(notes.map(&:first)).to contain_exactly(support.pubsub_token, admin.pubsub_token)
    expect(notes.map { |_, frame| frame['data'] }).to all(eq('account_id' => account.id))
    expect(count.call).to eq(before + 5)
  end

  it 'reads the last message of a long chat through its index (S4)' do
    rows = Array.new(300) do |n|
      { account_id: account.id, inbox_id: inbox.id, conversation_id: conversation.id, message_type: 0, content: "m#{n}",
        created_at: n.minutes.ago, updated_at: Time.current }
    end
    Message.insert_all!(rows)
    sql = []
    watch = ->(*, event) { sql << event[:sql] if event[:sql].include?('FROM messages') }
    row = nil
    ActiveSupport::Notifications.subscribed(watch, 'sql.active_record') do
      row = Omni::InboxRows.new(account: account).call([conversation], read_us: 1).sole
    end

    expect(row[:last_message][:content]).to eq('m0')
    expect(sql.join).to include('LIMIT 1')
    expect(sql.join).not_to include('DISTINCT ON')
  end

  it 'sends no row when there was nothing unread (N2)' do
    conversation.update!(assignee: sales, agent_last_seen_at: 1.minute.from_now)
    clear_enqueued_jobs
    Omni::InboxActionService.new(account: account, user: sales, role: 'agent').mark_read!(conversation)
    deliver
    expect(sent.map { |_, frame| frame['event'] }).not_to include('omni.inbox.row')
  end
end
