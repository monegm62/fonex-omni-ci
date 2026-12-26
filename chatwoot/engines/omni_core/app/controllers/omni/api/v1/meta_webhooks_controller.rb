# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The address of the comment channels. Checks by signature, not by sign-in.
      class MetaWebhooksController < ActionController::API
        DEFAULT_MAX_BODY_BYTES = 1_048_576

        def verify
          if params['hub.mode'].to_s == 'subscribe' && Omni::ChannelConfig.meta_verify_token?(params['hub.verify_token'].to_s)
            render plain: params['hub.challenge'].to_s, status: :ok
          else
            render json: { error: 'forbidden', message: 'Invalid webhook verify token' }, status: :forbidden
          end
        end

        def receive
          return render_payload_too_large if request.content_length.to_i > max_body_bytes

          raw_body = request.raw_post
          return render_payload_too_large if raw_body.bytesize > max_body_bytes

          intake = Omni::MetaWebhookIntake.new(raw_body: raw_body, signature: request.headers['X-Hub-Signature-256'])
          return render_payload_too_large if intake.too_large?
          return render json: { ok: true, ingested: intake.call } if intake.signed?
          return render json: { ok: true, ingested: 0 } unless intake.known?

          render json: { error: 'unauthorized', message: 'Invalid X-Hub-Signature-256' }, status: :unauthorized
        rescue JSON::ParserError
          render json: { error: 'bad_request', message: 'Invalid JSON payload' }, status: :bad_request
        end

        private

        def max_body_bytes
          ENV.fetch('OMNI_WEBHOOK_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES).to_i
        end

        def render_payload_too_large
          render json: { error: 'payload_too_large', message: 'Webhook payload exceeds maximum allowed size' },
                 status: :payload_too_large
        end
      end
    end
  end
end
