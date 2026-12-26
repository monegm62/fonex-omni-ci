# frozen_string_literal: true

module Omni
  # Once a day and when a server process starts. Nothing waits for it: an addition checks the licence itself.
  class LicenceCheckJob < ApplicationJob
    queue_as :housekeeping

    # A start never fails or waits because of the licence. Rake tasks and consoles do not ask.
    def self.at_start
      return unless defined?(::Rails::Server) || defined?(::Puma::CLI) || ::Sidekiq.server?

      perform_later
    rescue StandardError => e
      Rails.logger.warn("[Omni::LicenceCheckJob] not queued at start: #{e.class}")
    end

    def perform
      Omni::InstallationLicence.check!
    end
  end
end
