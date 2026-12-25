# frozen_string_literal: true

require_relative '../../../omni_spec_helper'

RSpec.describe Omni::Reports::AdherenceShiftTotals do
  let(:workspace) { Account.create!(name: 'Shift Totals Workspace') }
  let(:agent) { User.create!(name: 'Totals Agent', email: 'totals.agent@demo.local', password: 'Password123!') }
  let(:shift_start) { Time.utc(2026, 3, 2, 9) }
  let(:shift_end) { Time.utc(2026, 3, 2, 17) }

  def log!(state, from, till)
    Omni::AgentStateLog.create!(account: workspace, user: agent, state: state, started_at: from, ended_at: till)
  end

  def totals(now:, windows: [[agent.id, shift_start, shift_end]])
    described_class.new(account_id: workspace.id, now: now).call(windows)
  end

  it 'sums each state inside the shift, the ready time around it and the first and last activity' do
    log!('ready', shift_start - 1.hour, shift_start + 2.hours)
    log!('not_ready', shift_start + 2.hours, shift_start + 3.hours)
    log!('ready', shift_start + 3.hours, shift_end - 30.minutes)
    log!('offline', shift_end - 30.minutes, shift_end + 10.hours)

    day = totals(now: shift_end + 1.day).fetch([agent.id, shift_start.to_i])
    expect(day).to eq(
      ready: 6.5 * 3600, not_ready: 3600.0, day_ready: 7.5 * 3600,
      first_start: (shift_start - 1.hour).to_f, last_end: (shift_end - 30.minutes).to_f
    )
  end

  it 'counts a log that began days earlier and is still open, up to now, in every day it covers' do
    log!('ready', shift_start - 3.days, nil)
    windows = [[agent.id, shift_start - 1.day, shift_end - 1.day], [agent.id, shift_start, shift_end]]

    result = totals(now: shift_start + 2.hours, windows: windows)
    expect(result.transform_values { |day| day[:ready] }).to eq(
      [agent.id, (shift_start - 1.day).to_i] => 8.0 * 3600, [agent.id, shift_start.to_i] => 2.0 * 3600
    )
  end

  it 'leaves out days without activity and other workspaces' do
    other = Account.create!(name: 'Other Totals Workspace')
    Omni::AgentStateLog.create!(account: other, user: agent, state: 'ready', started_at: shift_start, ended_at: shift_end)

    expect(totals(now: shift_end)).to eq({})
    expect(totals(now: shift_end, windows: [])).to eq({})
  end
end
