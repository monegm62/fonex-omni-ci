# frozen_string_literal: true

module Omni
  # Short-lived HS256 tokens between omni-core, omni-ai (Phase 7), and
  # omni-flows (Phase 8). omni-flows uses its OWN signing secret
  # (OMNI_FLOWS_SERVICE_TOKEN_SECRET) — never the shared
  # OMNI_SERVICE_TOKEN_SECRET used by omni-core and omni-ai.
  # A token names its issuer and audience, carries the workspace it acts for,
  # and lives 60 seconds.
  module ServiceToken
    class Error < StandardError; end
    class ConfigurationError < StandardError; end

    ALGORITHM = 'HS256'
    LIFETIME = 60
    # Containers may disagree on the clock by a few seconds.
    CLOCK_LEEWAY = 10
    SERVICES = %w[omni-core omni-ai omni-flows].freeze

    module_function

    def validate!(env: ENV)
      shared = env.fetch('OMNI_SERVICE_TOKEN_SECRET', '').to_s.strip
      flows = env.fetch('OMNI_FLOWS_SERVICE_TOKEN_SECRET', '').to_s.strip
      return if shared.empty? || flows.empty?
      return unless ActiveSupport::SecurityUtils.secure_compare(shared, flows)

      raise ConfigurationError, 'OMNI_FLOWS_SERVICE_TOKEN_SECRET must differ from OMNI_SERVICE_TOKEN_SECRET'
    end

    def issue(audience:, account_id:, issuer: 'omni-core', secret: nil)
      signing_secret = secret.nil? ? secret_for(issuer) : secret.to_s
      raise Error, "#{secret_env_name(issuer)} is not set" if signing_secret.blank?
      raise Error, 'Unknown service name' unless SERVICES.include?(issuer) && SERVICES.include?(audience)

      now = Time.now.to_i
      JWT.encode({ iss: issuer, aud: audience, account_id: account_id.to_i, iat: now, exp: now + LIFETIME },
                 signing_secret, ALGORITHM)
    end

    def verify(token, issuer:, audience: 'omni-core', secret: nil)
      signing_secret = secret.nil? ? secret_for(issuer) : secret.to_s
      raise Error, "#{secret_env_name(issuer)} is not set" if signing_secret.blank?

      claims, = JWT.decode(token.to_s, signing_secret, true,
                           algorithm: ALGORITHM, iss: issuer, verify_iss: true, leeway: CLOCK_LEEWAY,
                           aud: audience, verify_aud: true, required_claims: %w[exp iat iss aud account_id])
      account_id = claims['account_id']
      raise Error, 'Service token has no valid account_id' unless account_id.is_a?(Integer) && account_id.positive?

      claims
    rescue JWT::DecodeError => e
      raise Error, "Invalid service token: #{e.message}"
    end

    # Reads the unverified issuer claim ONLY to pick which secret to verify
    # against (and check the controller's allow-list). Signature and iss are
    # then verified cryptographically by .verify.
    def claimed_issuer(token)
      payload, = JWT.decode(token.to_s, nil, false)
      payload.is_a?(Hash) ? payload['iss'].to_s : ''
    rescue JWT::DecodeError
      ''
    end

    def secret_for(issuer)
      ENV.fetch(secret_env_name(issuer), '').to_s.strip
    end

    def secret_env_name(issuer)
      issuer.to_s == 'omni-flows' ? 'OMNI_FLOWS_SERVICE_TOKEN_SECRET' : 'OMNI_SERVICE_TOKEN_SECRET'
    end

    def secret
      ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', '').to_s
    end
  end
end
