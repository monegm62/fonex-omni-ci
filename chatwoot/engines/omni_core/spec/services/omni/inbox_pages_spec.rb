# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# Screen review 2026-12-26, M1: the list goes on after its first page.
RSpec.describe Omni::InboxCursor do
  let(:account) { Account.create!(name: 'Acme Pages') }
  let(:inbox) { create(:inbox, account: account) }
  let(:start) { Time.zone.parse('2026-12-26T10:00:00.123456Z') }
  let(:supervisor) do
    create(:user, account: account, role: :agent).tap do |user|
      Omni::WorkspaceMembership.create!(account: account, user: user, role: 'supervisor')
      InboxMember.create!(inbox: inbox, user: user)
    end
  end

  before do
    Omni::WorkspaceSetting.find_or_create_by!(account: account).update!(sla_enabled: true, livechat_history_duration_min: 0)
    # Many equal values: two rows of one microsecond, of one priority, with and without a clock.
    10.times do |n|
      conversation = create(:conversation, account: account, inbox: inbox, priority: [nil, :low, :urgent][n % 3])
      conversation.update_columns(created_at: start + (n / 2).seconds, last_activity_at: start - (n / 3).seconds)
      next if (n % 4).zero?

      Omni::SlaConversation.find_or_initialize_by(account_id: account.id, conversation_id: conversation.id)
                           .update!(terms: { name: 'P' }, kind: 'first_response', cycle_started_at: start, due_at: start + (n / 4).hours)
    end
  end

  def read(**params)
    Omni::InboxQueryService.new(account: account, user: supervisor, role: 'supervisor', params: { scope: 'all', **params }).execute
  end

  def rows(result) = Omni::InboxRows.new(account: account).call(result[:conversations], read_us: 1)

  def walk(**params)
    seen = []
    after = nil
    loop do
      page = rows(read(per_page: 3, after: after, **params))
      seen.concat(page.pluck(:id))
      break if page.size < 3 || seen.size > 20

      yield seen if block_given?
      after = page.last[:cursor]
    end
    seen
  end

  %w[oldest_assigned newest_assigned latest_message highest_priority sla_due].each do |sort|
    it "reads every row once, in the order of the whole list: #{sort}" do
      whole = rows(read(sort: sort)).pluck(:id)
      expect(whole.size).to eq(10)
      expect(walk(sort: sort)).to eq(whole)
    end
  end

  it 'leaves out no row when one before the page goes to the top meanwhile' do
    whole = rows(read(sort: 'latest_message')).pluck(:id)
    seen = walk(sort: 'latest_message') { |ids| Conversation.where(id: ids.first).update_all(last_activity_at: start + 1.day) }
    expect(seen).to eq(whole)
  end

  it 'keeps the filters, and counts nothing for a next page' do
    Conversation.where(account_id: account.id).order(:id).limit(6).update_all(status: Conversation.statuses[:resolved])
    first = rows(read(scope: 'all_resolved', per_page: 4, sort: 'latest_message'))
    asked = []
    counted = ->(*, payload) { asked << payload[:sql] if payload[:sql].include?('COUNT(') }
    result = ActiveSupport::Notifications.subscribed(counted, 'sql.active_record') do
      read(scope: 'all_resolved', per_page: 4, sort: 'latest_message', after: first.last[:cursor])
    end
    expect(result[:conversations].map(&:status)).to eq(%w[resolved resolved])
    expect(asked).to be_empty
  end

  it 'refuses a place it cannot read' do
    expect { read(after: '1;drop') }.to raise_error(ArgumentError)
    expect { read(after: "#{'9' * 30},1,1,,") }.to raise_error(ArgumentError)
  end

  it 'takes the largest place its form allows without an error' do
    %w[oldest_assigned newest_assigned latest_message highest_priority sla_due].each do |sort|
      expect { read(sort: sort, after: "#{'9' * 16},#{'9' * 16},#{'9' * 16},9,#{'9' * 16}") }.not_to raise_error
    end
  end

  it 'keeps its filters in both parts of the order by due time' do
    first = Conversation.where(account_id: account.id).order(:id).limit(6)
    first.update_all(status: Conversation.statuses[:resolved])
    expect(walk(sort: 'sla_due', scope: 'all_resolved')).to match_array(first.ids)
  end

  # Without a sort of all rows, with the tables filled by the numbers of a large company.
  it 'reads "highest priority" and "due" pages through their indexes' do
    plans = %w[highest_priority sla_due].flat_map do |sort|
      asked = []
      watch = ->(*, event) { asked << event[:sql] if event[:sql].include?('FROM "conversations"') && event[:sql].include?('LIMIT') }
      ActiveSupport::Notifications.subscribed(watch, 'sql.active_record') { read(sort: sort) }
      asked
    end
    expect(plans.grep(/priority" DESC NULLS LAST/).size).to eq(1)
    expect(plans.grep(/INNER JOIN "omni"."sla_conversations"/).size).to eq(1)
    expect(plans.grep(/LEFT OUTER JOIN "omni"."sla_conversations"/)).to be_empty
  end
end
