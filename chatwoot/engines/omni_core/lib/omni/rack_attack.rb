# frozen_string_literal: true

require 'digest'

module Omni
  # Registers Rack::Attack throttles for public Fonex Omni endpoints without modifying Chatwoot core.
  module RackAttack
    WIDGET_SESSIONS_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/sessions/?\z}
    WIDGET_CONFIG_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/config/?\z}
    WIDGET_MESSAGES_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/messages/?\z}
    META_WEBHOOK_PATTERN = %r{\A/api/omni/v1/webhooks/meta/}
    CAMPAIGN_AUDIENCE_UPLOAD_PATTERN = %r{\A/api/omni/v1/campaigns/audience-uploads(?:\.\w+)?/?\z}
    CAMPAIGN_CREATE_PATTERN = %r{\A/api/omni/v1/campaigns(?:\.\w+)?/?\z}

    class << self
      def install!
        return if @installed || !defined?(::Rack::Attack)

        @installed = true
        register_widget_throttles!
        register_webhook_throttles!
        register_campaign_throttles!
      end

      private

      def register_widget_throttles!
        ::Rack::Attack.throttle(
          'omni/widget/sessions/ip',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_WIDGET_SESSIONS', '10').to_i },
          period: 1.minute
        ) do |req|
          req.remote_ip if req.post? && WIDGET_SESSIONS_PATTERN.match?(req.path)
        end

        ::Rack::Attack.throttle(
          'omni/widget/config/ip',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_WIDGET_CONFIG', '60').to_i },
          period: 1.minute
        ) do |req|
          req.remote_ip if req.get? && WIDGET_CONFIG_PATTERN.match?(req.path)
        end

        ::Rack::Attack.throttle(
          'omni/widget/messages/visitor',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_WIDGET_MESSAGES', '60').to_i },
          period: 1.minute
        ) do |req|
          next unless (req.get? || req.post?) && WIDGET_MESSAGES_PATTERN.match?(req.path)

          visitor_bucket_key(req)
        end
      end

      def register_webhook_throttles!
        # Meta webhooks are protected by HMAC-SHA256 signature verification and the 1 MB Rack body cap;
        # keep a generous per-remote-IP flood ceiling (default 6000/min) so shared Meta egress IPs do not 429 bursts.
        ::Rack::Attack.throttle(
          'omni/webhooks/meta/ip',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_META_WEBHOOK', '6000').to_i },
          period: 1.minute
        ) do |req|
          req.remote_ip if META_WEBHOOK_PATTERN.match?(req.path)
        end
      end

      def register_campaign_throttles!
        ::Rack::Attack.throttle(
          'omni/campaigns/audience_uploads/user',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_CAMPAIGN_UPLOADS', '10').to_i },
          period: 1.minute
        ) do |req|
          next unless req.post? && CAMPAIGN_AUDIENCE_UPLOAD_PATTERN.match?(req.path)

          bearer_or_ip_bucket_key(req)
        end

        ::Rack::Attack.throttle(
          'omni/campaigns/create/workspace',
          limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_CAMPAIGN_CREATE', '20').to_i },
          period: 1.minute
        ) do |req|
          next unless req.post? && CAMPAIGN_CREATE_PATTERN.match?(req.path)

          ws_id = req.get_header('HTTP_X_OMNI_WORKSPACE_ID').to_s.strip
          ws_id.present? ? "ws:#{ws_id}" : bearer_or_ip_bucket_key(req)
        end
      end

      def bearer_or_ip_bucket_key(req)
        auth = req.get_header('HTTP_AUTHORIZATION').to_s
        token = auth.start_with?('Bearer ') ? auth.delete_prefix('Bearer ').strip : ''
        return "user:#{Digest::SHA256.hexdigest(token)}" if token.present?

        "ip:#{req.remote_ip}"
      end

      def visitor_bucket_key(req)
        auth = req.get_header('HTTP_AUTHORIZATION').to_s
        token = if auth.start_with?('Bearer ')
                  auth.delete_prefix('Bearer ').strip
                else
                  req.get_header('HTTP_X_OMNI_WIDGET_SESSION').to_s.strip
                end
        return "visitor:#{Digest::SHA256.hexdigest(token)}" if token.present?

        "ip:#{req.remote_ip}"
      end
    end
  end
end
