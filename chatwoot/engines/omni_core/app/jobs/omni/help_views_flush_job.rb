# frozen_string_literal: true

module Omni
  class HelpViewsFlushJob < ApplicationJob
    queue_as :monitors_live

    def perform
      Omni::HelpViews.flush!
      Omni::HelpSearchMiss.flush!
    end
  end
end
