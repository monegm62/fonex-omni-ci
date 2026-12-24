# frozen_string_literal: true

module Omni
  # Handover timeouts do not run outside working hours (Phase 11 P11.3).
  module RoutingHandoverHold
    private

    # Splits the timed-out entries into those due now and those to hold: only Omni hours hold.
    def split_by_opening(entries, now)
      state = Hash.new do |memo, (workgroup, inbox)|
        memo[[workgroup, inbox]] = Omni::WorkingHours.state_at(now, account: @account, inbox: inbox, workgroup: workgroup)
      end
      entries.partition { |entry| state[[entry.workgroup, entry.conversation&.inbox]] != false }
    end

    # Closed: the wait starts again, so opening time does not bounce every held chat at once and a
    # held row is not read again every sweep. The conditions keep a reply that just cleared it.
    def postpone_handovers!(entries, now)
      return if entries.empty?

      fallback = Omni::WorkspaceSetting.find_by(account_id: @account.id)&.default_handover_timeout_sec.to_i
      fallback = Omni::InboxTransferService::DEFAULT_HANDOVER_SEC unless fallback.positive?
      deadline = Omni::QueueEntry.arel_table[:handover_deadline_at]
      entries.group_by(&:workgroup).each do |workgroup, held|
        wait = workgroup.handover_timeout_sec.positive? ? workgroup.handover_timeout_sec : fallback
        Omni::QueueEntry.where(id: held.map(&:id), status: 'assigned').where(deadline.lteq(now))
                        .update_all(handover_deadline_at: now + wait.seconds, updated_at: now)
      end
    end
  end
end
