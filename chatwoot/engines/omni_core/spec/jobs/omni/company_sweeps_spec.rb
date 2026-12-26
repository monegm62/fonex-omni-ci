# frozen_string_literal: true

require_relative '../../omni_spec_helper'

# They run every 15 seconds: a company with nothing to do must cost nothing.
RSpec.describe 'Sweeps over all companies' do
  include ActiveSupport::Testing::TimeHelpers

  def company(name, timeout: nil, status: :active)
    Account.create!(name: name, status: status).tap do |account|
      Omni::WorkspaceSetting.create!(account: account, agent_disconnect_timeout_sec: timeout) if timeout
    end
  end

  def ready_agent(account, seen: Time.current)
    user = User.create!(email: "sweep.#{SecureRandom.hex(4)}@demo.local", name: 'Sweep Agent', password: "TestPass1!#{SecureRandom.hex(4)}")
    Omni::AgentState.create!(account: account, user: user, state: 'ready', since: seen, last_heartbeat_at: seen)
  end

  def statements(&)
    count = 0
    counter = ->(*, event) { count += 1 unless event[:cached] || event[:name] == 'SCHEMA' }
    ActiveSupport::Notifications.subscribed(counter, 'sql.active_record', &)
    count
  end

  it 'marks who is gone by the time each company has set' do
    default = ready_agent(company('Default'), seen: 90.seconds.ago)
    patient = ready_agent(company('Patient', timeout: 300), seen: 90.seconds.ago)
    never = ready_agent(company('Never', timeout: 0), seen: 1.day.ago)
    here = ready_agent(company('Here'))

    expect(Omni::AgentDisconnectSweepJob.perform_now).to eq(1)
    expect([default, patient, never, here].map { |row| row.reload.state }).to eq(%w[disconnected ready ready ready])
  end

  [Omni::AgentDisconnectSweepJob, Omni::HandoverTimeoutSweepJob].each do |job|
    it "asks the same number of questions for one idle company as for many (#{job.name.demodulize})" do
      ready_agent(company('One'))
      job.perform_now
      one = statements { job.perform_now }
      12.times { |i| ready_agent(company("Many #{i}")) }

      expect(statements { job.perform_now }).to eq(one)
    end
  end
end
