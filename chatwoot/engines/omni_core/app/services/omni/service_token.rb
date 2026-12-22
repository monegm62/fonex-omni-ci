# frozen_string_literal: true

module Omni
  # Short-lived HS256 tokens between omni-core and omni-ai (Phase 7). Both
  # services sign with OMNI_SERVICE_TOKEN_SECRET; a token names its issuer and
  # audience, carries the workspace it acts for, and lives 60 seconds. Same
  # claims as omni-ai's app/service_token.py.
  module ServiceToken
    class Error < StandardError; end

    ALGORITHM = 'HS256'
    LIFETIME = 60
    # Containers may disagree on the clock by a few seconds.
    CLOCK_LEEWAY = 10
    SERVICES = %w[omni-core omni-ai].freeze

    module_function

    def issue(audience:, account_id:, issuer: 'omni-core', secret: self.secret)
      raise Error, 'OMNI_SERVICE_TOKEN_SECRET is not set' if secret.blank?
      raise Error, 'Unknown service name' unless SERVICES.include?(issuer) && SERVICES.include?(audience)

      now = Time.now.to_i
      JWT.encode({ iss: issuer, aud: audience, account_id: account_id.to_i, iat: now, exp: now + LIFETIME },
                 secret, ALGORITHM)
    end

    def verify(token, issuer:, audience: 'omni-core', secret: self.secret)
      raise Error, 'OMNI_SERVICE_TOKEN_SECRET is not set' if secret.blank?

      claims, = JWT.decode(token.to_s, secret, true,
                           algorithm: ALGORITHM, iss: issuer, verify_iss: true, leeway: CLOCK_LEEWAY,
                           aud: audience, verify_aud: true, required_claims: %w[exp iat iss aud account_id])
      account_id = claims['account_id']
      raise Error, 'Service token has no valid account_id' unless account_id.is_a?(Integer) && account_id.positive?

      claims
    rescue JWT::DecodeError => e
      raise Error, "Invalid service token: #{e.message}"
    end

    def secret
      ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', '').to_s
    end
  end
end
