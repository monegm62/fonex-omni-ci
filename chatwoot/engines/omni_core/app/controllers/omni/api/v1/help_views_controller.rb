# frozen_string_literal: true

require 'base64'

module Omni
  module Api
    module V1
      # The article page is cached, so its view is reported by a tiny image: one Redis increment, no database.
      class HelpViewsController < ActionController::API
        PIXEL = Base64.decode64('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7').freeze

        def show
          Omni::HelpViews.bump(params[:id]) if params[:id].to_s.match?(/\A\d{1,18}\z/)
          response.set_header('Cache-Control', 'no-store')
          send_data PIXEL, type: 'image/gif', disposition: 'inline'
        end
      end
    end
  end
end
