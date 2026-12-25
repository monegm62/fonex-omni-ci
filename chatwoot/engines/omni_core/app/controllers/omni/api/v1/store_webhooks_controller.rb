# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The address a store posts its events to. No login: the token names the store, the platform's
      # signature is the proof. Answers at once; the work is done in a job.
      class StoreWebhooksController < ActionController::API
        def receive
          return head :payload_too_large if too_large?

          connection = Omni::StoreConnection.find_by(token: params[:token].to_s, enabled: true)
          return head :not_found unless connection

          adapter = adapter_for(connection)
          return render json: { ok: true } if adapter.ping?
          return head :unauthorized unless adapter.valid?(connection.secret)

          accept(connection, adapter)
        end

        private

        def accept(connection, adapter)
          body = JSON.parse(request.raw_post)
          return head :bad_request unless body.is_a?(Hash)
          return head :unauthorized if adapter.stale?(body)
          # 200: a store disables a webhook that keeps failing.
          return render json: { ok: true, stored: false } unless Omni::StoreEvents.enabled?(connection.account_id)

          result = Omni::StoreEvents::Intake.call(connection: connection, adapter: adapter, body: body)
          render json: { ok: true, stored: result == :stored }
        rescue JSON::ParserError, TypeError, NoMethodError => e
          # A body shaped differently from what the platform documents.
          Rails.logger.warn("[Omni::StoreWebhooksController] connection_id=#{connection.id} error=#{e.class}")
          head :bad_request
        end

        def adapter_for(connection)
          Omni::StoreEvents::Adapters.for(connection, headers: request.headers, raw: request.raw_post,
                                                      query: request.query_parameters)
        end

        def too_large?
          max = ENV.fetch('OMNI_WEBHOOK_MAX_BODY_BYTES', Omni::WebhookBodyLimitMiddleware::DEFAULT_MAX_BODY_BYTES).to_i
          request.content_length.to_i > max || request.raw_post.bytesize > max
        end
      end
    end
  end
end
