# frozen_string_literal: true

module Omni
  class HandoverTimeoutSweepJob < ApplicationJob
    queue_as :monitors_live

    def perform(account_id = nil)
      started_at = Time.current
      t0 = Process.clock_gettime(Process::CLOCK_MONOTONIC)
      affected = 0

      with_overdue = ::Account.active.where(id: Omni::RoutingEngine.overdue_handovers.select(:account_id))
      accounts = account_id ? ::Account.where(id: account_id) : with_overdue
      accounts.find_each do |account|
        affected += Omni::RoutingEngine.new(account: account).sweep_handover_timeouts!
      end

      duration_ms = ((Process.clock_gettime(Process::CLOCK_MONOTONIC) - t0) * 1000.0).round(2)
      Omni::SweeperTelemetry.record_run!(
        job_name: 'handover_sweep', started_at: started_at,
        duration_ms: duration_ms, affected_count: affected
      )
      affected
    end
  end
end
