# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# The picture of a big company costs a third of a second, so it is made only for somebody who looks.
RSpec.describe Omni::MonitorSnapshotPublisher do
  let(:account) { Account.create!(name: 'Watched') }
  let(:job) { Omni::MonitorBroadcastJob }

  before do
    Redis::Alfred.with { |conn| conn.keys('omni:monitor:*').each { |key| conn.del(key) } }
    jobs.clear
  end

  def jobs = ActiveJob::Base.queue_adapter.enqueued_jobs
  def pictures = jobs.select { |entry| entry['job_class'] == job.name }
  def change! = described_class.notify!(account_id: account.id, reason: 'conversation.updated')

  it 'computes nothing while nobody watches, and still forgets the old picture' do
    aggregator = Omni::MonitorAggregator.new(account: account)
    aggregator.overview
    expect(described_class.read_cached_snapshot(account.id)).to be_present
    100.times { change! }

    expect(pictures).to be_empty
    expect(described_class.read_cached_snapshot(account.id)).to be_nil
    expect(aggregator.overview.dig(:meta, :cached)).to be(false)
  end

  it 'sends a picture at once to a page that opens' do
    described_class.watched!(account.id, opened: true)

    expect(pictures.size).to eq(1)
    expect(Time.zone.at(pictures.first[:at])).to be_within(1.second).of(Time.current)
  end

  it 'makes one picture every few seconds, however much changes' do
    described_class.watched!(account.id)
    50.times { change! }
    expect(pictures.size).to eq(1)

    job.perform_now(account.id)
    jobs.clear
    50.times { change! }
    expect(pictures.size).to eq(1)
    expect(Time.zone.at(pictures.first[:at])).to be_within(1.second).of(described_class::EVERY.from_now)
  end

  it 'uses the picture that is still right instead of making it again' do
    Omni::MonitorAggregator.new(account: account).overview
    expect_any_instance_of(Omni::MonitorAggregator).not_to receive(:build_unscoped_snapshot)

    job.perform_now(account.id)
  end

  it 'counts a page as watching a little longer than the time between two of its checks' do
    described_class.watched!(account.id)

    expect(Redis::Alfred.with { |conn| conn.ttl(described_class.watch_key(account.id)) }).to be_between(61, 180)
  end
end
