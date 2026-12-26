# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /flows/messages: a flow run's messages, in order, once per batch_id.
      class FlowsMessagesController < FlowsBaseController
        def create
          conversation
          response = once('batch', body['batch_id']) do
            conversation.with_lock do
              refuse_released_run!
              poster = Omni::FlowMessagePoster.new(conversation: conversation, actor: actor, system_event: system_event)
              messages = poster.post!(body['items'])
              { message_ids: messages.map(&:id) }
            end
          end
          render json: response
        end
      end
    end
  end
end
