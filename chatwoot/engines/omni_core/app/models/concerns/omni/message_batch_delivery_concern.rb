# frozen_string_literal: true

module Omni
  # Prepended to Message. Messages of one flow batch hold their own send job; the last one
  # queues a single job that sends them all in order (Omni::FlowMessagePoster).
  module MessageBatchDeliveryConcern
    # nil: an ordinary message. []: held. Ids: send these, in this order.
    attr_accessor :omni_batch

    private

    def send_reply
      return super if omni_batch.nil?

      Omni::SendFlowBatchJob.perform_later(omni_batch) if omni_batch.any?
    end
  end
end
