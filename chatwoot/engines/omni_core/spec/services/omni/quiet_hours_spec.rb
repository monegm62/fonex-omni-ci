# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# The arithmetic of quiet hours, in the company's own time zone.
RSpec.describe Omni::QuietHours do
  let!(:account) { Account.create!(name: 'Quiet WS') }
  let!(:setting) { Omni::WorkspaceSetting.create!(account: account, timezone: 'Asia/Riyadh') }

  def hours(from: '22:00', till: '08:00', zone: 'Asia/Riyadh')
    setting.update!(quiet_hours_enabled: true, quiet_hours_from: from, quiet_hours_to: till, timezone: zone)
    described_class.for(account.id)
  end

  def at(text, zone = 'Asia/Riyadh') = ActiveSupport::TimeZone[zone].parse(text)

  it 'is Off by default and for a company with no settings' do
    expect(setting.quiet_hours_enabled).to be(false)
    expect(described_class.for(account.id)).to be_nil
    expect(described_class.for(Account.create!(name: 'No settings').id)).to be_nil
  end

  it 'ends in the morning, before and after midnight, and holds nothing by day' do
    quiet = hours
    expect(quiet.over_at(at('2027-01-12 23:30'))).to eq(at('2027-01-13 08:00'))
    expect(quiet.over_at(at('2027-01-13 03:00'))).to eq(at('2027-01-13 08:00'))
    expect(quiet.over_at(at('2027-01-12 22:00'))).to eq(at('2027-01-13 08:00'))
    expect(quiet.over_at(at('2027-01-13 08:00'))).to eq(at('2027-01-13 08:00'))
    expect(quiet.over_at(at('2027-01-13 12:00'))).to eq(at('2027-01-13 12:00'))
  end

  it 'can be inside one day' do
    quiet = hours(from: '13:00', till: '15:30')
    expect(quiet.over_at(at('2027-01-12 14:00'))).to eq(at('2027-01-12 15:30'))
    expect(quiet.covers?(at('2027-01-12 16:00'))).to be(false)
  end

  it 'follows the clock on the wall when it changes' do
    zone = 'Europe/Berlin' # 28 March 2027: 02:00 becomes 03:00
    expect(hours(zone: zone).over_at(at('2027-03-27 23:00', zone))).to eq(Time.utc(2027, 3, 28, 6))
  end

  it 'does not count its own time as waiting time' do
    quiet = hours
    expect(quiet.awake_seconds(at('2027-01-12 21:00'), at('2027-01-13 09:00'))).to eq(2.hours)
    expect(quiet.awake_seconds(at('2027-01-12 23:00'), at('2027-01-13 07:00'))).to eq(0)
    expect(quiet.awake_seconds(at('2027-01-12 09:00'), at('2027-01-15 09:00'))).to eq(3 * 14.hours)
  end

  it 'refuses times that are not times, and an empty span' do
    expect(setting.update(quiet_hours_from: '25:00')).to be(false)
    expect(setting.update(quiet_hours_from: '08:00', quiet_hours_to: '08:00')).to be(false)
  end
end
