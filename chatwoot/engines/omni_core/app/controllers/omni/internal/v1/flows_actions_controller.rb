# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /flows/actions/{key}: one platform action, done once per action_id.
      class FlowsActionsController < FlowsBaseController
        def create
          key = params[:key].to_s
          return render_error('not_found', 'No such action', :not_found) unless Omni::FlowActionService::KEYS.include?(key)

          conversation
          args = body['args'] || {}
          raise Omni::FlowError.new('invalid_args', 'args must be an object') unless args.is_a?(Hash)

          response = once('action', body['action_id']) do
            conversation.with_lock do
              refuse_released_run!
              service = Omni::FlowActionService.new(account: account, conversation: conversation, actor: actor,
                                                    request: request, system_event: system_event)
              { result: service.call(key, args) }
            end
          end
          render json: response
        end
      end
    end
  end
end
