# frozen_string_literal: true

module Omni
  module Sla
    # Counted time: round the clock, or only the open hours of the workgroup, else of the workspace.
    class TimeMath
      MAX_DAYS = 800

      def initialize(account:, workgroup_id:, business_hours:)
        return unless business_hours

        workgroup = workgroup_id && Omni::Workgroup.for_account(account.id).find_by(id: workgroup_id)
        @hours = Omni::WorkingHours.new(account: account, workgroup: workgroup)
      end

      # nil when the hours never open long enough.
      def add(from, seconds)
        @hours ? @hours.add_open_seconds(from, seconds, max_days: MAX_DAYS) : from + seconds
      end

      def between(from, to)
        @hours ? @hours.open_seconds_between(from, to, max_days: MAX_DAYS) : (to - from).to_i
      end
    end
  end
end
