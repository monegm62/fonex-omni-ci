# frozen_string_literal: true

module Omni
  # Recomputes the workspace Realtime Monitor snapshot on the high-priority `monitors_live`
  # queue, writes Redis only if the version counter has not advanced (🟡 6), and broadcasts
  # full snapshots to unrestricted supervisors and leak-free signals to restricted ones (🟠 1).
  class MonitorBroadcastJob < ApplicationJob
    queue_as :monitors_live

    def perform(account_id, reason = 'updated', workgroup_ids = [])
      # Release trailing-edge lock FIRST so any commit during/after DB read schedules a new run (🟠 1).
      Omni::MonitorSnapshotPublisher.release_debounce_lock!(account_id)

      account = ::Account.find_by(id: account_id)
      return unless account

      start_version = Omni::MonitorSnapshotPublisher.current_version(account.id)
      snapshot = Omni::MonitorAggregator.new(account: account).build_unscoped_snapshot

      Omni::MonitorSnapshotPublisher.write_snapshot_if_current!(
        account_id: account.id,
        expected_version: start_version,
        snapshot: snapshot
      )

      Omni::MonitorBroadcaster.broadcast_full(
        account_id: account.id,
        event: 'monitor.snapshot',
        payload: snapshot.merge(reason: reason.to_s)
      )
      Omni::MonitorBroadcaster.broadcast_signal(
        account_id: account.id,
        event: 'monitor.dirty',
        payload: { reason: reason.to_s, workgroup_ids: Array(workgroup_ids).map(&:to_i) }
      )
    end
  end
end
