# frozen_string_literal: true

module Omni
  # Rejects oversized Meta and store webhook request bodies at the Rack layer before Rails parses JSON,
  # and keeps every channel webhook's parameters (the customer's words) out of the logs.
  class WebhookBodyLimitMiddleware
    DEFAULT_MAX_BODY_BYTES = 1_048_576
    META_WEBHOOK_PATH = %r{\A/api/omni/v1/webhooks/(?:meta|stores)/}
    CHANNEL_WEBHOOK_PATH = %r{\A/(?:webhooks|twilio|api/omni/v1/webhooks)/}
    PAYLOAD_TOO_LARGE_BODY = '{"error":"payload_too_large","message":"Webhook payload exceeds maximum allowed size"}'

    def initialize(app)
      @app = app
    end

    def call(env)
      # Logs only: controllers still read the real parameters.
      env['action_dispatch.parameter_filter'] = [/./] if CHANNEL_WEBHOOK_PATH.match?(env['PATH_INFO'].to_s)
      return @app.call(env) unless guarded_request?(env)

      max_bytes = max_body_bytes
      return payload_too_large_response if content_length_exceeded?(env, max_bytes)
      return payload_too_large_response if stream_exceeded?(env, max_bytes)

      @app.call(env)
    end

    private

    def guarded_request?(env)
      env['REQUEST_METHOD'] == 'POST' && META_WEBHOOK_PATH.match?(env['PATH_INFO'].to_s)
    end

    def max_body_bytes
      ENV.fetch('OMNI_WEBHOOK_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES).to_i
    end

    def content_length_exceeded?(env, max_bytes)
      env['CONTENT_LENGTH'].to_i > max_bytes
    end

    def stream_exceeded?(env, max_bytes)
      input = env['rack.input']
      return false unless input

      chunk = input.read(max_bytes + 1)
      input.rewind if input.respond_to?(:rewind)
      chunk.to_s.bytesize > max_bytes
    end

    def payload_too_large_response
      [
        413,
        { 'content-type' => 'application/json; charset=utf-8' },
        [PAYLOAD_TOO_LARGE_BODY]
      ]
    end
  end
end
