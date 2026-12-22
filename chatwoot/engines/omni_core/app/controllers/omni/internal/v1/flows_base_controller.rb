# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # Service-to-service API for omni-flows (docs/phase-8-wire-contract.md). Only iss=omni-flows;
      # the token's workspace owns every record, and the account_id sent must be that workspace.
      class FlowsBaseController < BaseController
        MAX_KEY = 200
        # Customer text, contact details and what a flow writes about them.
        LOG_FILTERED_PARAMS = %i[items args text title subtitle body header footer note description variables email phone].freeze

        before_action :require_same_account!

        rescue_from ActiveRecord::RecordNotFound do
          render_error('not_found', 'No such record in this workspace', :not_found)
        end
        rescue_from Omni::FlowError do |e|
          render_error(e.code, e.message, e.status)
        end
        rescue_from ActiveRecord::RecordInvalid do |e|
          render_error('invalid_record', e.record.errors.full_messages.to_sentence, :unprocessable_entity)
        end

        private

        def allowed_issuers
          %w[omni-flows]
        end

        def process_action(*)
          request.set_header('action_dispatch.parameter_filter',
                             Rails.application.config.filter_parameters + LOG_FILTERED_PARAMS)
          super
        end

        def require_same_account!
          return if params[:account_id].to_s == service_account_id.to_s

          render_error('account_mismatch', 'account_id must be the workspace of the token', :forbidden)
        end

        def render_error(code, message, status)
          render json: { error: code, message: message }, status: status
        end

        def account
          @account ||= ::Account.find(service_account_id)
        end

        def body
          request.request_parameters
        end

        def conversation
          @conversation ||= ::Conversation.find_by!(account_id: service_account_id, id: body['conversation_id'])
        end

        def actor
          @actor ||= Omni::FlowActor.for(account: account, run_id: body['run_id'])
        end

        # Call under the conversation's row lock, which a release holds too.
        def refuse_released_run!
          run_id = body['run_id'].to_s
          return unless Omni::FlowRequest.exists?(account_id: service_account_id, kind: 'released_run', key: run_id)

          raise Omni::FlowError.new('human_owns', 'This run was released', status: :conflict)
        end

        def system_event
          event = body['system_event']
          return event if event.nil? || Omni::ConversationOwner::SYSTEM_EVENTS.include?(event)

          raise Omni::FlowError.new('invalid_system_event',
                                    "system_event is one of: #{Omni::ConversationOwner::SYSTEM_EVENTS.join(', ')}")
        end

        # Does the block once per (kind, key): the claim, the work and the answer commit together,
        # a refusal keeps nothing, and a repeat (even a concurrent one) gets the first answer.
        def once(kind, key)
          key = key.to_s
          raise Omni::FlowError.new('invalid_key', "#{kind} id is required") unless key.length.between?(1, MAX_KEY)

          scope = Omni::FlowRequest.where(account_id: service_account_id, kind: kind, key: key)
          done = scope.first
          return done.response if done

          ActiveRecord::Base.transaction do
            claim = Omni::FlowRequest.create!(account_id: service_account_id, kind: kind, key: key)
            yield.as_json.tap { |response| claim.update!(response: response) }
          end
        rescue ActiveRecord::RecordNotUnique
          winner = scope.first
          raise unless winner

          winner.response
        end
      end
    end
  end
end
