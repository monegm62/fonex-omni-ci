# frozen_string_literal: true

module Omni
  class SlaTarget < ApplicationRecord
    self.table_name = 'omni.sla_targets'

    scope :open, -> { where(state: %w[running paused]) }

    def overdue?(at)
      breached_at.present? || (due_at.present? && at > due_at)
    end

    # Answered or resolved: met, or missed when that was after the due time.
    def settle!(at, user_id: nil)
      late = overdue?(at)
      breached = late ? (breached_at || due_at) : nil
      update!(state: late ? 'missed' : 'met', breached_at: breached, completed_at: at, settled_at: breached || at,
              user_id: self.user_id || user_id)
    end

    # Nothing left to measure (no longer applies). A late one stays a miss.
    def drop!(at)
      overdue?(at) ? settle!(at) : update!(state: 'cancelled', due_at: nil, warn_at: nil)
    end
  end
end
