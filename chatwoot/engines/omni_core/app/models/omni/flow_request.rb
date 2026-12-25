# frozen_string_literal: true

module Omni
  # A batch_id or action_id omni-flows already had done (Phase 8 S5), with what was answered.
  class FlowRequest < ApplicationRecord
    self.table_name = 'omni.flow_requests'

    KEEP_FOR = 7.days

    validates :kind, :key, presence: true
  end
end
