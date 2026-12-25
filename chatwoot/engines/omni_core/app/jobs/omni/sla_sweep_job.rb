# frozen_string_literal: true

module Omni
  class SlaSweepJob < ApplicationJob
    queue_as :monitors_live

    def perform
      Omni::Sla::Sweep.run
    end
  end
end
