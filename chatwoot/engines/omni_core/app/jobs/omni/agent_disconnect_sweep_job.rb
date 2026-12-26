# frozen_string_literal: true

module Omni
  class AgentDisconnectSweepJob < ApplicationJob
    queue_as :monitors_live

    def perform(account_id = nil)
      started_at = Time.current
      t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      affected = 0

      accounts = ::Account.where(id: account_id || Omni::AgentStateService.accounts_with_stale_agents)
      accounts.find_each do |account|
        affected += Omni::AgentStateService.new(account: account).sweep_disconnected!
      end

      duration_ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000.0).round(2)
      Omni::SweeperTelemetry.record_run!(
        job_name: 'disconnect_sweep', started_at: started_at,
        duration_ms: duration_ms, affected_count: affected
      )
      affected
    end
  end
end
