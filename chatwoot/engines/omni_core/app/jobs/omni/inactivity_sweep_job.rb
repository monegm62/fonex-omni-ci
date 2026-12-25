# frozen_string_literal: true

module Omni
  class InactivitySweepJob < ApplicationJob
    queue_as :monitors_live

    def perform
      Omni::InactivitySweep.run
    end
  end
end
