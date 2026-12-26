# frozen_string_literal: true

require 'json'
require 'jwt'
require 'net/http'
require 'uri'

module Omni
  class JwtVerifier
    class VerificationError < StandardError; end

    ROLE_PRIORITY = [
      %w[omni_admin admin],
      %w[omni_supervisor supervisor],
      %w[omni_agent agent],
      %w[omni_collaborator collaborator]
    ].freeze

    DEFAULT_CACHE_TTL = 300
    # A token signed with a kid we do not know may mean Keycloak rotated its
    # keys; refetching is allowed at most once per interval per process, so
    # forged tokens cannot turn every request into a call to Keycloak.
    FORCED_REFRESH_INTERVAL = 30
    REFRESH_MUTEX = Mutex.new
    # After a failed fetch the keys we have are used, and Keycloak is asked again this many seconds later.
    RETRY_INTERVAL = 30
    FETCH_MUTEX = Mutex.new
    # A key that was taken away in Keycloak must not live on here for ever.
    MAX_KEY_AGE = 12 * 3600

    class << self
      def reset_cache!
        @jwks_cache = nil
        @jwks_fresh_until = nil
        @jwks_usable_until = nil
        @last_forced_refresh_at = nil
      end

      # True at most once per FORCED_REFRESH_INTERVAL for the whole process.
      def claim_forced_refresh!
        REFRESH_MUTEX.synchronize do
          now = Time.now
          return false if @last_forced_refresh_at && (now - @last_forced_refresh_at) < FORCED_REFRESH_INTERVAL

          @last_forced_refresh_at = now
          true
        end
      end

      def jwks_set(jwks_url:, force_refresh: false)
        return fetch_jwks(jwks_url) if force_refresh || @jwks_cache.nil? || Time.now >= @jwks_usable_until
        # One thread asks for new keys; the others go on with the ones we have.
        return @jwks_cache unless Time.now >= @jwks_fresh_until && FETCH_MUTEX.try_lock

        begin
          fetch_jwks(jwks_url)
        rescue VerificationError => e
          # Keycloak may be restarting. Its last keys still prove a token, and the token's own end still counts.
          Rails.logger.warn("[Omni::JwtVerifier] #{e.message}; still using the last keys")
          @jwks_fresh_until = Time.now + RETRY_INTERVAL
          @jwks_cache
        ensure
          FETCH_MUTEX.unlock
        end
      end

      private

      def fetch_jwks(jwks_url)
        uri = URI.parse(jwks_url)
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == 'https'
        http.open_timeout = 3
        http.read_timeout = 5
        response = http.get(uri.request_uri)
        raise VerificationError, "JWKS endpoint returned HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

        keys = JWT::JWK::Set.new(JSON.parse(response.body))
        @jwks_usable_until = Time.now + MAX_KEY_AGE
        @jwks_fresh_until = Time.now + ENV.fetch('OMNI_OIDC_JWKS_TTL', DEFAULT_CACHE_TTL).to_i
        @jwks_cache = keys
      rescue VerificationError
        raise
      rescue StandardError => e
        raise VerificationError, "Failed to fetch JWKS: #{e.message}"
      end
    end

    def initialize(
      issuer: Omni::OidcConfig.issuer,
      jwks_url: Omni::OidcConfig.jwks_url,
      client_id: Omni::OidcConfig.client_id,
      jwks_loader: nil
    )
      @issuer = issuer
      @jwks_url = jwks_url
      @client_id = client_id
      @jwks_loader = jwks_loader
    end

    def verify(token)
      raise VerificationError, 'Missing bearer token' if token.blank?

      payload = decode_with_jwks(token, force_refresh: false)
      validate_client_claim!(payload)
      normalize_claims(payload)
    rescue JWT::DecodeError => e
      raise VerificationError, "Token validation failed: #{e.message}"
    end

    private

    def decode_with_jwks(token, force_refresh:)
      jwks = load_jwks(force_refresh: force_refresh)
      decode_against(token, jwks)
    rescue JWT::VerificationError, JWT::DecodeError
      raise if force_refresh || !refresh_worthwhile?(token, jwks)

      decode_with_jwks(token, force_refresh: true)
    end

    def decode_against(token, jwks)
      payload, = JWT.decode(
        token,
        nil,
        true,
        {
          algorithms: ['RS256'],
          iss: @issuer,
          verify_iss: true,
          verify_expiration: true,
          verify_not_before: true,
          jwks: jwks
        }
      )
      payload
    end

    # Only a well-formed token whose kid is missing from the cached key set
    # can be fixed by refetching the keys.
    def refresh_worthwhile?(token, jwks)
      return false if jwks.nil?

      _payload, header = JWT.decode(token, nil, false)
      kid = header['kid'].to_s
      return false if kid.empty? || jwks.any? { |jwk| jwk[:kid].to_s == kid }

      self.class.claim_forced_refresh!
    rescue JWT::DecodeError
      false
    end

    def load_jwks(force_refresh:)
      return @jwks_loader.call(force_refresh) if @jwks_loader

      self.class.jwks_set(jwks_url: @jwks_url, force_refresh: force_refresh)
    end

    def validate_client_claim!(payload)
      return if @client_id.blank?

      azp = payload['azp']
      aud = Array(payload['aud'])
      return if azp == @client_id || aud.include?(@client_id)

      raise VerificationError, 'Token client/audience mismatch'
    end

    def normalize_claims(payload)
      email = payload['email'].to_s.strip.downcase
      subject = payload['sub'].to_s.strip
      raise VerificationError, 'Token missing required sub claim' if subject.blank?
      raise VerificationError, 'Token missing required email claim' if email.blank?

      name = payload['name'].presence || [payload['given_name'], payload['family_name']].compact.join(' ').strip
      name = email.split('@').first if name.blank?

      {
        issuer: payload['iss'],
        subject: subject,
        email: email,
        email_verified: payload['email_verified'] == true,
        name: name,
        role: extract_role(payload),
        raw: payload
      }
    end

    def extract_role(payload)
      roles = []
      roles.concat(Array(payload['omni_roles']))
      roles.concat(Array(payload.dig('realm_access', 'roles')))
      roles.concat(Array(payload.dig('resource_access', @client_id, 'roles')))

      ROLE_PRIORITY.each do |kc_role, omni_role|
        return omni_role if roles.include?(kc_role)
      end

      nil
    end
  end
end
