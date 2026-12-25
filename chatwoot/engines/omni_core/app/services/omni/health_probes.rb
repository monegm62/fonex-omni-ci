# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  # Low-level parallel HTTP, Postgres, Redis, and Sidekiq probes for HealthAggregator.
  module HealthProbes
    private

    def ai_worker_headers
      secret = ENV.fetch('OMNI_SERVICE_TOKEN_SECRET', '').to_s.strip
      return {} if secret.empty?

      token = Omni::ServiceToken.issue(issuer: 'omni-core', audience: 'omni-ai', account_id: 1, secret: secret)
      { 'Authorization' => "Bearer #{token}" }
    rescue StandardError
      {}
    end

    def check_postgres
      ActiveRecord::Base.connection.execute('SELECT 1')
      true
    rescue StandardError
      false
    end

    def postgres_version(available)
      ActiveRecord::Base.connection.select_value('SHOW server_version').to_s.split.first if available
    rescue StandardError
      nil
    end

    def redis_client
      Redis.new(url: ENV.fetch('REDIS_URL', 'redis://localhost:6379/0'),
                connect_timeout: self.class::SERVICE_TIMEOUT, read_timeout: self.class::SERVICE_TIMEOUT)
    end

    def check_redis
      defined?(Redis) && redis_client.ping == 'PONG'
    rescue StandardError
      false
    end

    def redis_version(available)
      redis_client.info('server')['redis_version'] if available && defined?(Redis)
    rescue StandardError
      nil
    end

    def keycloak_discovery_url
      issuer = Omni::OidcConfig.issuer.to_s.strip
      issuer.empty? ? '' : "#{issuer.chomp('/')}/.well-known/openid-configuration"
    end

    def probe_http(url, name:, headers: {})
      uri = URI.parse(url)
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = uri.scheme == 'https'
      http.open_timeout = http.read_timeout = self.class::SERVICE_TIMEOUT
      res = http.get(uri.request_uri, headers)
      body = res.body.present? ? JSON.parse(res.body) : {}
      { name: name, status: res.is_a?(Net::HTTPSuccess) ? 'ok' : 'down',
        version: body.is_a?(Hash) ? body['version'] : nil,
        body: body.is_a?(Hash) ? body : nil }
    rescue StandardError
      { name: name, status: 'down', version: nil, body: nil }
    end
  end
end
