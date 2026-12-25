# frozen_string_literal: true

module Omni
  # omni-flows gives up on a run long before a week: older idempotency keys are no longer needed.
  class PurgeFlowRequestsJob < ApplicationJob
    queue_as :monitors_live

    def perform
      Omni::FlowRequest.where(Omni::FlowRequest.arel_table[:created_at].lt(Omni::FlowRequest::KEEP_FOR.ago)).delete_all
    end
  end
end
