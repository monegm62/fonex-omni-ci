# frozen_string_literal: true

require 'digest'

module Omni
  # Registers Rack::Attack throttles for public Fonex Omni endpoints without modifying Chatwoot core.
  module RackAttack # rubocop:disable Metrics/ModuleLength -- one list of every public throttle
    # Rails reads whatever follows a dot as a format, so every ending is the same address.
    ENDING = '(?:\.[^/]*)?/?\z'
    WIDGET_PATTERN = %r{\A/api/omni/v1/widget/([^/.]+)/(sessions|config|messages)#{ENDING}}
    CSAT_PATTERN = %r{\A/api/omni/v1/(csat-survey|widget/[^/]+/csat/[^/]+)#{ENDING}}
    # Checked by signature or secret address in the controller; each sends all companies' events from a few addresses.
    WEBHOOK_PATTERN = %r{\A/(?:bot(?:/|\z)|webhooks/(?:whatsapp|instagram)|api/omni/v1/webhooks/)}
    META_WEBHOOK_PATTERN = %r{\A/api/omni/v1/webhooks/meta/}
    # The token ends at a slash or a dot: Rails routes `/x.json` and `/x/` to the same store.
    STORE_WEBHOOK_PATTERN = %r{\A/api/omni/v1/webhooks/stores/([^./]+)}
    CAMPAIGN_AUDIENCE_UPLOAD_PATTERN = %r{\A/api/omni/v1/campaigns/audience-uploads#{ENDING}}
    INVITATION_LINKS_PATTERN = %r{\A/api/omni/v1/invitation-links/}
    INVITATION_CLAIM_PATTERN = %r{\A/api/omni/v1/me/invitations/claim#{ENDING}}
    CAMPAIGN_CREATE_PATTERN = %r{\A/api/omni/v1/campaigns#{ENDING}}

    class << self
      def install!
        return if @installed || !defined?(::Rack::Attack)

        @installed = true
        # Other services call from inside the network, many requests from one address. nginx never publishes these paths.
        ::Rack::Attack.safelist('omni/internal') { |req| req.path.start_with?('/api/omni/internal/') }
        register_address_throttles!
        register_widget_throttles!
        register_webhook_throttles!
        register_campaign_throttles!
        register_csat_throttle!
        register_invitation_throttles!
      end

      # Not under Chatwoot's limit per address.
      def counted_apart?(req)
        WEBHOOK_PATTERN.match?(req.path) || bearer_token(req).present?
      end

      private

      # The token is not checked yet, so the ceiling per address holds back a caller who makes tokens up.
      def register_address_throttles!
        per_minute('omni/token', 'OMNI_RATE_LIMIT_TOKEN', 600) { |req| bearer_or_ip_bucket_key(req) if bearer_token(req).present? }
        per_minute('omni/address', 'OMNI_RATE_LIMIT_ADDRESS', 30_000) { |req| req.remote_ip unless WEBHOOK_PATTERN.match?(req.path) }
        per_minute('omni/webhooks/ip', 'OMNI_RATE_LIMIT_WEBHOOK_IP', 30_000) { |req| req.remote_ip if WEBHOOK_PATTERN.match?(req.path) }
      end

      # Many customers of one mobile operator share one address, so the limits of an address are high and
      # count each web chat apart. One visitor has a low limit, whatever the address.
      def register_widget_throttles!
        per_minute('omni/widget/config/ip', 'OMNI_RATE_LIMIT_WIDGET_CONFIG', 600) do |req|
          widget_address_key(req) if widget_action?(req, 'config')
        end
        per_minute('omni/widget/sessions/ip', 'OMNI_RATE_LIMIT_WIDGET_SESSIONS', 120) do |req|
          widget_address_key(req) if req.post? && widget_action?(req, 'sessions') && !widget_visitor(req)
        end
        per_minute('omni/widget/sessions/visitor', 'OMNI_RATE_LIMIT_WIDGET_RESUMES', 30) do |req|
          widget_visitor(req) if req.post? && widget_action?(req, 'sessions')
        end
        per_minute('omni/widget/messages/visitor', 'OMNI_RATE_LIMIT_WIDGET_MESSAGES', 60) do |req|
          widget_visitor(req) || widget_address_key(req) if widget_action?(req, 'messages')
        end
        per_minute('omni/widget/messages/ip', 'OMNI_RATE_LIMIT_WIDGET_ADDRESS_MESSAGES', 600) do |req|
          widget_address_key(req) if req.post? && widget_action?(req, 'messages') && widget_visitor(req)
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

      def bearer_token(req)
        auth = req.get_header('HTTP_AUTHORIZATION').to_s
        auth.start_with?('Bearer ') ? auth.delete_prefix('Bearer ').strip : ''
      end

      def bearer_or_ip_bucket_key(req)
        token = bearer_token(req)
        return "user:#{Digest::SHA256.hexdigest(token)}" if token.present?

        "ip:#{req.remote_ip}"
      end

      def widget_action?(req, action)
        req.path[WIDGET_PATTERN, 2] == action
      end

      # Rails also accepts the token with encoded letters: every spelling is the same web chat.
      def widget_token(req)
        ::Rack::Utils.unescape_path(req.path[WIDGET_PATTERN, 1])
      end

      def widget_address_key(req)
        "#{req.remote_ip}:#{Digest::SHA256.hexdigest(widget_token(req))}"
      end

      # The visitor of a valid token, not the token: every opening of the chat gives a new one.
      def widget_visitor(req)
        auth = req.get_header('HTTP_AUTHORIZATION').to_s
        token = auth.start_with?('Bearer ') ? auth.delete_prefix('Bearer ') : req.get_header('HTTP_X_OMNI_WIDGET_SESSION').to_s
        claims = Omni::WidgetSecurity.verify_visitor_token(token.strip, expected_website_token: widget_token(req))
        claims && "visitor:#{Digest::SHA256.hexdigest("#{claims[:website_token]}:#{claims[:source_id]}")}"
      end
    end
  end
end
