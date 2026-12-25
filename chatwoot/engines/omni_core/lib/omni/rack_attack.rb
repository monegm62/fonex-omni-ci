# frozen_string_literal: true

require 'digest'

module Omni
  # Registers Rack::Attack throttles for public Fonex Omni endpoints without modifying Chatwoot core.
  module RackAttack # rubocop:disable Metrics/ModuleLength -- one list of every public throttle
    WIDGET_SESSIONS_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/sessions/?\z}
    WIDGET_CONFIG_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/config/?\z}
    WIDGET_MESSAGES_PATTERN = %r{\A/api/omni/v1/widget/[^/]+/messages/?\z}
    CSAT_PATTERN = %r{\A/api/omni/v1/(csat-survey|widget/[^/]+/csat/[^/]+)(\.\w+)?/?\z}
    META_WEBHOOK_PATTERN = %r{\A/api/omni/v1/webhooks/meta/}
    # The token ends at a slash or a dot: Rails routes `/x.json` and `/x/` to the same store.
    STORE_WEBHOOK_PATTERN = %r{\A/api/omni/v1/webhooks/stores/([^./]+)}
    CAMPAIGN_AUDIENCE_UPLOAD_PATTERN = %r{\A/api/omni/v1/campaigns/audience-uploads(?:\.\w+)?/?\z}
    INVITATION_LINKS_PATTERN = %r{\A/api/omni/v1/invitation-links/}
    INVITATION_CLAIM_PATTERN = %r{\A/api/omni/v1/me/invitations/claim(?:\.\w+)?/?\z}
    CAMPAIGN_CREATE_PATTERN = %r{\A/api/omni/v1/campaigns(?:\.\w+)?/?\z}

    class << self
      def install!
        return if @installed || !defined?(::Rack::Attack)

        @installed = true
        # Other services call from inside the network, many requests from one address. nginx never publishes these paths.
        ::Rack::Attack.safelist('omni/internal') { |req| req.path.start_with?('/api/omni/internal/') }
        register_widget_throttles!
        register_webhook_throttles!
        register_campaign_throttles!
        register_csat_throttle!
        register_invitation_throttles!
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

      def register_csat_throttle!
        per_minute('omni/csat/ip', 'OMNI_RATE_LIMIT_CSAT', 30) { |req| req.remote_ip if CSAT_PATTERN.match?(req.path) }
      end

      def register_webhook_throttles!
        # Meta webhooks are protected by HMAC-SHA256 signature verification and the 1 MB Rack body cap;
        # keep a generous per-remote-IP flood ceiling (default 6000/min) so shared Meta egress IPs do not 429 bursts.
        per_minute('omni/webhooks/meta/ip', 'OMNI_RATE_LIMIT_META_WEBHOOK', 6000) do |req|
          req.remote_ip if META_WEBHOOK_PATTERN.match?(req.path)
        end
        # Per store address: the platforms send from shared addresses.
        per_minute('omni/webhooks/stores', 'OMNI_RATE_LIMIT_STORE_WEBHOOK', 6000) do |req|
          token = req.path[STORE_WEBHOOK_PATTERN, 1]
          Digest::SHA256.hexdigest(token) if token
        end
        # A high ceiling against made-up tokens; the platforms send all stores from a few addresses.
        per_minute('omni/webhooks/stores/ip', 'OMNI_RATE_LIMIT_STORE_WEBHOOK_IP', 30_000) do |req|
          req.remote_ip if STORE_WEBHOOK_PATTERN.match?(req.path)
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

      # Sending invitations is limited in Omni::InvitationActions, after the role check: here a
      # stranger could name a workspace in the header and use up its quota.
      def register_invitation_throttles!
        per_minute('omni/invitation_links/ip', 'OMNI_RATE_LIMIT_INVITATION_LINKS', 10) do |req|
          req.remote_ip if req.post? && INVITATION_LINKS_PATTERN.match?(req.path)
        end

        per_minute('omni/invitation_claims/user', 'OMNI_RATE_LIMIT_INVITATION_CLAIMS', 10) do |req|
          bearer_or_ip_bucket_key(req) if req.post? && INVITATION_CLAIM_PATTERN.match?(req.path)
        end
      end

      def per_minute(name, setting, default, &)
        ::Rack::Attack.throttle(name, limit: ->(_req) { ENV.fetch(setting, default).to_i }, period: 1.minute, &)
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
