# frozen_string_literal: true

module Omni
  # The Profile Settings "Handover Timeout" (Q8-11 b): a conversation a bot handed over is still
  # waiting in its queue. Queued once per handover; fires at most once per queue entry.
  class FlowHandoverTimeoutJob < ApplicationJob
    queue_as :monitors_live

    MIN_WAIT = 1.minute

    def perform(account_id, queue_entry_id)
      entry = Omni::QueueEntry.for_account(account_id).find_by(id: queue_entry_id, status: 'queued')
      return unless entry&.conversation&.open?
      return wait_for_opening(entry) if closed_now?(entry)

      Omni::FlowEvents.emit(entry.conversation, 'handover_timeout', event_id: "handover_timeout:#{entry.id}")
    end

    private

    def closed_now?(entry)
      conversation = entry.conversation
      Omni::WorkingHours.state_at(Time.current, account: conversation.account, inbox: conversation.inbox,
                                                workgroup: entry.workgroup) == false
    end

    # Closed: look again one Handover Timeout later. Dropped once the flows are off.
    def wait_for_opening(entry)
      timeout = Omni::FlowWorkspace.where(account_id: entry.account_id, active: true).pick(:handover_timeout_sec).to_i
      return unless timeout.positive?

      self.class.set(wait: [timeout.seconds, MIN_WAIT].max).perform_later(entry.account_id, entry.id)
    end
  end
end
