# frozen_string_literal: true

module Omni
  # The Profile Settings "Handover Timeout" (Q8-11 b): a conversation a bot handed over is still
  # waiting in its queue. Queued once per handover; fires at most once per queue entry.
  class FlowHandoverTimeoutJob < ApplicationJob
    queue_as :monitors_live

    def perform(account_id, queue_entry_id)
      entry = Omni::QueueEntry.for_account(account_id).find_by(id: queue_entry_id, status: 'queued')
      return unless entry&.conversation&.open?

      Omni::FlowEvents.emit(entry.conversation, 'handover_timeout', event_id: "handover_timeout:#{entry.id}")
    end
  end
end
