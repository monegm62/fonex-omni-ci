# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # POST /flows/release: a run that had taken a customer's message failed, or no run took a
      # queued one. Once per run and message.
      class FlowsReleasesController < FlowsBaseController
        def create
          conversation
          run_id = body['run_id'].to_s
          raise Omni::FlowError.new('invalid_run', 'run_id is required') if run_id.blank?

          response = once('release', "#{run_id}:#{body['message_id']}") do
            conversation.with_lock { { released: release(run_id) } }
          end
          render json: response
        end

        private

        # Also of an erased customer: nothing is written about them, and omni-flows would ask again and again.
        def conversation
          @conversation ||= ::Conversation.find_by!(account_id: service_account_id, id: body['conversation_id'])
        end

        def release(run_id)
          # Refused from now on, whatever the answer: the run is over.
          Omni::FlowRequest.create_or_find_by!(account_id: service_account_id, kind: 'released_run', key: run_id)
          Omni::DispatchFallback.release(conversation, run_id: run_id, message_id: body['message_id'].presence&.to_i,
                                                       reason: body['reason'].to_s.truncate(255))
        end
      end
    end
  end
end
