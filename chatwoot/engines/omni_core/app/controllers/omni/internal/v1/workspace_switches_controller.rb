# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Read-only: omni-ai learns which of the workspace's On/Off switches
      # (wayfinder #18) are On. Only the token's workspace is answered; the
      # switches are written by an Admin through Livechat settings, never here.
      class WorkspaceSwitchesController < BaseController
        def show
          setting = Omni::WorkspaceSetting.find_by(account_id: service_account_id) ||
                    Omni::WorkspaceSetting.new(account_id: service_account_id)
          render json: setting.resolved_ai_switches.merge(
            web_search_allowed_domains: setting.resolved_web_search_allowed_domains
          )
        end
      end
    end
  end
end
