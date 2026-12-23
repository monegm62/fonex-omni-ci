# frozen_string_literal: true

require 'json'
require 'net/http'
require 'uri'

module Omni
  class HealthAggregator
    SERVICE_TIMEOUT = 1.5

    def call(detailed: false)
      db_ok = check_postgres
      redis_ok = check_redis

      overall = db_ok && redis_ok ? 'ok' : 'degraded'

      base = {
        status: overall,
        service: 'omni-core',
        version: OmniCore::VERSION,
        timestamp: Time.current.iso8601
      }
      return base unless detailed

      base.merge(
        dependencies: {
          postgres: { status: db_ok ? 'ok' : 'error' },
          redis: { status: redis_ok ? 'ok' : 'error' },
          keycloak: probe_http(keycloak_discovery_url, name: 'keycloak')
        },
        services: [
          { name: 'omni-core', version: OmniCore::VERSION, status: overall },
          { name: 'chatwoot-base', version: Chatwoot.config[:version] || '4.20.3-mit', status: 'ok' },
          probe_service('omni-ai', ENV.fetch('OMNI_AI_URL', 'http://omni-ai:8001')),
          probe_service('omni-flows', ENV.fetch('OMNI_FLOWS_URL', 'http://omni-flows:8002')),
          probe_service('omni-voice', ENV.fetch('OMNI_VOICE_URL', 'http://omni-voice:8003'))
        ]
      )
    end

    private

    def check_postgres
      ActiveRecord::Base.connection.execute('SELECT 1')
      true
    rescue StandardError
      false
    end

    def check_redis
      return false unless defined?(Redis)

      redis = Redis.new(url: ENV.fetch('REDIS_URL', 'redis://localhost:6379/0'))
      redis.ping == 'PONG'
    rescue StandardError
      false
    end

    def keycloak_discovery_url
      issuer = Omni::OidcConfig.issuer
      "#{issuer.chomp('/')}/.well-known/openid-configuration"
    end

    def probe_service(name, base_url)
      result = probe_http("#{base_url.chomp('/')}/health", name: name)
      {
        name: name,
        version: result[:version] || 'unknown',
        status: result[:status]
      }
    end

    def probe_http(url, name:)
      uri = URI.parse(url)
      http = Net::HTTP.new(uri.host, uri.port)
      http.use_ssl = uri.scheme == 'https'
      http.open_timeout = SERVICE_TIMEOUT
      http.read_timeout = SERVICE_TIMEOUT
      res = http.get(uri.request_uri)
      body = res.body.present? ? JSON.parse(res.body) : {}
      {
        name: name,
        status: res.is_a?(Net::HTTPSuccess) ? 'ok' : 'error',
        version: body['version']
      }
    rescue StandardError
      { name: name, status: 'unreachable', version: 'unknown' }
    end
  end
end
