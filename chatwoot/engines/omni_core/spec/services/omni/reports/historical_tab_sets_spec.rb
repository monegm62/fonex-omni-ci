# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

# Review of phases 4-6, headroom H1: Historical computes only the grouping
# sets of the tab it answers. Every series a tab shows must equal the one
# from the full pass; series the tab does not show come back empty.
RSpec.describe Omni::Reports::HistoricalPerformanceService do
  let!(:workspace) do
    Account.create!(name: 'Tab Sets Reports').tap do |acct|
      Omni::WorkspaceSetting.create!(account: acct, timezone: 'UTC')
    end
  end
  let!(:inbox) do
    Inbox.create!(account: workspace, name: 'Tab Sets Webchat',
                  channel: Channel::WebWidget.create!(account: workspace, website_url: 'https://tabsets.example.test'))
  end
  let!(:agent) { User.create!(name: 'Tab Agent', email: 'tabsets.agent@example.test', password: 'Password1!') }
  let!(:workgroup) { Omni::Workgroup.create!(account: workspace, name: 'Tab Sets WG', priority: 1) }
  # Sorts before 'Tab Sets WG', so a tie on total is visible in the order.
  let!(:abandon_desk) { Omni::Workgroup.create!(account: workspace, name: 'Abandon Desk', priority: 2) }
  let(:t0) { Time.utc(2026, 1, 5, 10, 0, 0) }
  let(:scope) { Omni::Reports::ScopeContext.new(account: workspace, user: agent, role: 'admin') }
  let(:window) { { from: '2026-01-05', to: '2026-01-05' } }

  # Response keys of each series (dot path into the response).
  def series_keys
    {
      daily: 'trends.daily', weekly: 'trends.weekly', monthly: 'trends.monthly',
      by_channel: 'by_channel', by_workgroup: 'by_workgroup', by_agent: 'by_agent',
      by_platform: 'by_platform', by_day_hour: 'by_day_hour',
      abandoned_daily: 'abandoned_trends.daily', abandoned_weekly: 'abandoned_trends.weekly',
      abandoned_monthly: 'abandoned_trends.monthly', metrics_monthly: 'metrics_monthly'
    }
  end

  before do
    Omni::WorkspaceMembership.create!(account: workspace, user: agent, role: 'admin')
    resolved = create_conv(assignee: agent, status: :resolved)
    Omni::QueueEntry.create!(account: workspace, conversation: resolved, workgroup: workgroup, status: 'completed',
                             priority: 1, enqueued_at: t0, assigned_at: t0 + 60, completed_at: t0 + 660)
    Omni::ConversationEvent.record!(account: workspace, conversation: resolved, actor: agent,
                                    event_type: 'assigned', summary: 'assigned', occurred_at: t0 + 60)
    Omni::ConversationEvent.record!(account: workspace, conversation: resolved, actor: agent,
                                    event_type: 'resolved', summary: 'resolved', occurred_at: t0 + 660)
    abandoned = create_conv
    Omni::QueueEntry.create!(account: workspace, conversation: abandoned, workgroup: abandon_desk, status: 'abandoned',
                             priority: 1, enqueued_at: t0, abandoned_at: t0 + 120)
  end

  def create_conv(assignee: nil, status: :open, at: t0)
    contact = Contact.create!(account: workspace, name: 'Tab Customer', email: "#{SecureRandom.hex(4)}@example.test")
    ci = ContactInbox.create!(contact: contact, inbox: inbox, source_id: SecureRandom.hex(6))
    Conversation.create!(account: workspace, inbox: inbox, contact: contact, contact_inbox: ci,
                         assignee: assignee, status: status, created_at: at)
  end

  def dig(data, path)
    data.dig(*path.split('.').map(&:to_sym))
  end

  def series_of(data)
    series_keys.transform_values { |path| dig(data, path) }
  end

  it 'returns, for every tab, the series it shows exactly as the full pass and nothing else' do
    full = described_class.new(scope: scope).call(window.merge(tab: 'metrics'), all_sets: true)
    expect(series_of(full).values).to all(be_present)

    described_class::TAB_SETS.each do |tab, tab_sets|
      # Metrics also keeps the trend of the granularity (day here) for its export.
      sets = tab == 'metrics' ? tab_sets + [:daily] : tab_sets
      data = described_class.new(scope: scope).call(window.merge(tab: tab))
      expect(data[:kpis].except(:misses_count, :misses_impacted_count, :transfers_count, :manual_joined_count))
        .to eq(full[:kpis].except(:misses_count, :misses_impacted_count, :transfers_count, :manual_joined_count))
      series_of(data).each do |set, value|
        if sets.include?(set)
          expected = series_of(full)[set]
          # The Routed tab merges score-board extras into the agent rows.
          value = value.map { |row| row.slice(*expected.first.keys) } if tab == 'routed' && set == :by_agent
          expect(value).to eq(expected), "#{tab}: #{set} differs from the full pass"
          expect(value).to be_present
        else
          expect(value).to eq([]), "#{tab}: #{set} should not be computed"
        end
      end
    end
  end

  # CI run 50323992636: two agent rows with the same total came back in a
  # different order from two passes (hash aggregate order). Ties are ordered
  # by name, then id, so every pass and every refresh lists them the same way.
  it 'orders breakdown rows with equal totals by name, the same in every pass' do
    # Each breakdown on the tab that shows it, then in the full pass.
    { 'routed' => [:by_agent, ['Tab Agent', 'Unassigned']],
      'metrics' => [:by_workgroup, ['Abandon Desk', 'Tab Sets WG']] }.each do |tab, (key, names)|
      [false, true].each do |all_sets|
        data = described_class.new(scope: scope).call(window.merge(tab: tab), all_sets: all_sets)
        expect(data[key].map { |row| row[:name] }).to eq(names), "#{tab} #{key} (all_sets: #{all_sets})"
      end
    end
  end

  it 'keeps the export trend of the Metrics tab for the chosen granularity' do
    data = described_class.new(scope: scope).call(window.merge(tab: 'metrics', granularity: 'week'))
    expect(data[:trend]).to be_present
    expect(data[:trend].first[:total]).to eq(2)
  end

  # Averages are summed per local hour first, then rolled up: they must stay
  # sum / count of the conversations, not an average of the hours' averages.
  it 'weighs averages by conversation across hours, skipping rows without a value' do
    later = t0 + 4.hours
    Omni::QueueEntry.create!(account: workspace, conversation: create_conv(at: later), workgroup: workgroup,
                             status: 'completed', priority: 1, enqueued_at: later, assigned_at: later + 300,
                             completed_at: later + 600)
    create_conv(at: later) # never queued: no wait

    data = described_class.new(scope: scope).call(window)

    # Waits 60 and 120 at 10:00, 300 at 14:00.
    expect(data[:kpis]).to include(total_conversations: 4, avg_wait_sec: 160.0)
    expect(data[:by_day_hour].values_at(10, 14).map { |row| row[:avg_wait_sec] }).to eq([90.0, 300.0])
  end

  it 'computes for a card export only the series the card names, as the full pass does' do
    full = described_class.new(scope: scope).call(window, all_sets: true)

    series_keys.each_value do |card|
      data = described_class.new(scope: scope).call(window.merge(card: card), all_sets: true)
      expect(dig(data, card)).to eq(dig(full, card)), "#{card} differs from the full pass"
      expect(series_of(data).values.count(&:present?)).to eq(1), "#{card}: other series were computed"
    end
    expect(described_class.new(scope: scope).call(window.merge(card: 'kpis'), all_sets: true)[:kpis]).to eq(full[:kpis])
  end

  it 'computes no series for a card that is not one of them' do
    data = described_class.new(scope: scope).call(window.merge(card: 'handled_rows'), all_sets: true)
    expect(series_of(data).values).to all(eq([]))
  end

  it 'buckets by_day_hour in the workspace time zone, half hours included' do
    Omni::WorkspaceSetting.find_or_create_by!(account: workspace).update!(timezone: 'Asia/Kolkata')

    by_hour = described_class.new(scope: scope).call(window)[:by_day_hour]

    # 10:00 UTC is 15:30 in Kolkata.
    expect(by_hour.map { |row| row[:total] }).to eq(Array.new(24, 0).tap { |hours| hours[15] = 2 })
    expect(by_hour[15][:avg_wait_sec]).to eq(90.0)
  end

  it 'exports any Historical card in full, whatever tab the request names' do
    export = Omni::Reports::ExportService.new(scope: scope)
                                         .call(slug: 'historical-performance', format: 'csv',
                                               params: window.merge(tab: 'overall', card: 'by_workgroup'))
    expect(export.body).to include('Tab Sets WG')
  end
end
