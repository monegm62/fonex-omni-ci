# frozen_string_literal: true

module Omni
  # Phase 11 B3: periodic channel health sweep (registered in Omni::CronSchedule
  # on the `monitors_live` queue). Never calls Meta.
  class ChannelHealthSweepJob < ApplicationJob
    queue_as :monitors_live

    def perform
      Omni::ChannelHealthEvaluator.sweep_all!
      Omni::WhatsappAppWebhook.alert_missing!
    end
  end
end
