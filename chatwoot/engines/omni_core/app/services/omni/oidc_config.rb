# frozen_string_literal: true

module Omni
  class OidcConfig
    class ConfigurationError < StandardError; end

    DEV_DEFAULTS = {
      issuer: 'http://localhost:8088/auth/realms/fonex-omni',
      jwks_url: 'http://localhost:8080/auth/realms/fonex-omni/protocol/openid-connect/certs',
      client_id: 'omni-web'
    }.freeze

    LOCALHOST_PATTERN = %r{\Ahttps?://(localhost|127\.0\.0\.1)(:|/|\z)}i

    class << self
      def validate!(env: ENV, production: Rails.env.production?)
        return unless production
        return if ActiveModel::Type::Boolean.new.cast(env['SECRET_KEY_BASE_DUMMY'])

        missing = %w[OMNI_OIDC_ISSUER OMNI_OIDC_JWKS_URL OMNI_OIDC_CLIENT_ID].select { |k| env[k].to_s.strip.empty? }
        raise ConfigurationError, "Missing required OIDC env vars in production: #{missing.join(', ')}" if missing.any?

        %w[OMNI_OIDC_ISSUER OMNI_OIDC_JWKS_URL].each do |key|
          next unless LOCALHOST_PATTERN.match?(env[key].to_s.strip)

          raise ConfigurationError, "#{key} cannot point to localhost in production"
        end
      end

      def issuer(env: ENV, production: Rails.env.production?)
        fetch_setting('OMNI_OIDC_ISSUER', :issuer, env: env, production: production)
      end

      def jwks_url(env: ENV, production: Rails.env.production?)
        fetch_setting('OMNI_OIDC_JWKS_URL', :jwks_url, env: env, production: production)
      end

      def client_id(env: ENV, production: Rails.env.production?)
        fetch_setting('OMNI_OIDC_CLIENT_ID', :client_id, env: env, production: production)
      end

      private

      def fetch_setting(env_key, default_key, env:, production:)
        value = env[env_key].to_s.strip
        return value unless value.empty?

        raise ConfigurationError, "Missing required #{env_key} in production" if production

        DEV_DEFAULTS.fetch(default_key)
      end
    end
  end
end
