# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The owner's maintenance notice, for anybody signed in. The banner asks again now and then,
      # so a notice set while the app is open shows up too.
      class MaintenanceController < BaseController
        self.actions_without_workspace = %w[show].freeze

        def show
          render json: { maintenance: Omni::Installation.first&.maintenance }
        end
      end
    end
  end
end
