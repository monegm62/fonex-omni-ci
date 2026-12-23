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

    class << self
      def reset_cache!
        @jwks_cache = nil
        @jwks_fetched_at = nil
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
        ttl = ENV.fetch('OMNI_OIDC_JWKS_TTL', DEFAULT_CACHE_TTL).to_i
        return @jwks_cache if !force_refresh && @jwks_cache && @jwks_fetched_at && (Time.now - @jwks_fetched_at) < ttl

        uri = URI.parse(jwks_url)
        http = Net::HTTP.new(uri.host, uri.port)
        http.use_ssl = uri.scheme == 'https'
        http.open_timeout = 3
        http.read_timeout = 5
        response = http.get(uri.request_uri)
        raise VerificationError, "JWKS endpoint returned HTTP #{response.code}" unless response.is_a?(Net::HTTPSuccess)

        parsed = JSON.parse(response.body)
        @jwks_cache = JWT::JWK::Set.new(parsed)
        @jwks_fetched_at = Time.now
        @jwks_cache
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
