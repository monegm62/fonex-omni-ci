# frozen_string_literal: true

module Omni
  # Works on one export or erase; the argument is the request's id only. A lost job is started again by
  # Omni::PrivacySweepJob.
  class PrivacyRequestJob < ApplicationJob
    queue_as :low

    def perform(request_id)
      next_round = Omni::Privacy::Runner.new(request_id).call
      self.class.set(wait_until: next_round).perform_later(request_id) if next_round
    end
  end
end
