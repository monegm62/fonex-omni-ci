# frozen_string_literal: true

module Omni
  # Phase 11 B3 + review fixes F4–F5, G3–G4: parallel, short-timeout, short-cached health
  # aggregator. Checks real Sidekiq & Celery worker heartbeats independently from omni-ai /health,
  # and decides `not_installed` from installation config rather than an empty URL.
  class HealthAggregator
    include Omni::HealthProbes

    SERVICE_TIMEOUT = 1.5
    CACHE_TTL_SECONDS = 5.0
    WORKER_HEARTBEAT_TTL_SEC = 60.0

    @cache_mutex = Mutex.new
    @cached_detailed = nil
    @cached_at = nil

    class << self
      def reset_cache!
        @cache_mutex.synchronize { @cached_detailed = @cached_at = nil }
      end

      def fetch_cache(now)
        @cache_mutex.synchronize { @cached_detailed if @cached_detailed && @cached_at && (now - @cached_at) < CACHE_TTL_SECONDS }
      end

      def store_cache(payload, now)
        @cache_mutex.synchronize do
          @cached_detailed = payload
          @cached_at = now
        end
      end

      # F5: decides whether an optional service is installed from explicit compose/env
      # configuration (`OMNI_VOICE_INSTALLED`, `OMNI_INSTALLED_SERVICES`), never an empty URL.
      def service_installed?(service_name)
        env_flag = ENV.fetch("#{service_name.upcase.tr('-', '_')}_INSTALLED", nil)
        return %w[true 1 yes].include?(env_flag.to_s.strip.downcase) unless env_flag.nil?

        list = ENV.fetch('OMNI_INSTALLED_SERVICES', nil)
        return list.split(',').map(&:strip).include?(service_name) unless list.nil?

        service_name != 'omni-voice'
      end
    end

    def call(detailed: false, bypass_cache: false)
      now = Time.current
      if detailed && !bypass_cache && (cached = self.class.fetch_cache(now))
        return cached
      end

      db_ok = check_postgres
      redis_ok = check_redis
      overall = db_ok && redis_ok ? 'ok' : 'degraded'
      checked_iso = now.iso8601
      return { status: overall, service: 'omni-core', timestamp: checked_iso } unless detailed

      payload = build_detailed_payload(overall: overall, db_ok: db_ok, redis_ok: redis_ok, checked_iso: checked_iso)
      self.class.store_cache(payload, now)
      payload
    end

    private

    def build_detailed_payload(overall:, db_ok:, redis_ok:, checked_iso:)
      probes = run_parallel_probes(checked_iso)
      services = [
        { name: 'omni-core', status: overall == 'ok' ? 'ok' : 'down', version: OmniCore::VERSION, last_checked_at: checked_iso },
        check_sidekiq_worker(redis_ok, checked_iso),
        sanitize_service('omni-ai', probes[:omni_ai]),
        build_ai_worker(probes[:omni_ai], probes[:omni_ai_worker], checked_iso),
        sanitize_service('omni-flows', probes[:omni_flows]),
        sanitize_service('omni-voice', probes[:omni_voice]),
        sanitize_service('keycloak', probes[:keycloak]),
        { name: 'postgres', status: db_ok ? 'ok' : 'down', version: postgres_version(db_ok), last_checked_at: checked_iso },
        { name: 'redis', status: redis_ok ? 'ok' : 'down', version: redis_version(redis_ok), last_checked_at: checked_iso }
      ]
      {
        status: overall, service: 'omni-core', version: OmniCore::VERSION, timestamp: checked_iso, checked_at: checked_iso,
        dependencies: { postgres: { status: db_ok ? 'ok' : 'down' }, redis: { status: redis_ok ? 'ok' : 'down' },
                        keycloak: { status: probes[:keycloak][:status] } },
        services: services
      }
    end

    def run_parallel_probes(checked_iso)
      ai_url = ENV.fetch('OMNI_AI_URL', 'http://omni-ai:8001')
      specs = {
        omni_ai: ['omni-ai', ai_url, '/health', {}],
        omni_ai_worker: ['omni-ai-worker', ai_url, '/internal/worker-health', ai_worker_headers],
        omni_flows: ['omni-flows', ENV.fetch('OMNI_FLOWS_URL', 'http://omni-flows:8002'), '/health', {}],
        omni_voice: ['omni-voice', ENV.fetch('OMNI_VOICE_URL', 'http://omni-voice:8003'), '/health', {}],
        keycloak: ['keycloak', keycloak_discovery_url, '', {}]
      }
      specs.transform_values { |args| Thread.new { run_single_probe(*args, checked_iso) } }
           .transform_values { |thread| safe_join(thread, checked_iso) }
    end

    def run_single_probe(svc_name, url, suffix, hdrs, checked_iso)
      check_name = svc_name == 'omni-ai-worker' ? 'omni-ai' : svc_name
      if check_name != 'keycloak' && !self.class.service_installed?(check_name)
        return { status: 'not_installed', version: nil, last_checked_at: checked_iso }
      end
      return { status: 'down', version: nil, last_checked_at: checked_iso } if url.to_s.strip.empty?

      probe_http(suffix.empty? ? url : "#{url.chomp('/')}#{suffix}", name: svc_name, headers: hdrs)
        .merge(last_checked_at: checked_iso)
    end

    def safe_join(thread, checked_iso)
      thread.join(SERVICE_TIMEOUT + 0.5)
      thread.value || { status: 'down', version: nil, last_checked_at: checked_iso }
    rescue StandardError
      { status: 'down', version: nil, last_checked_at: checked_iso }
    end

    def sanitize_service(name, raw)
      status = %w[ok down not_installed].include?(raw[:status].to_s) ? raw[:status].to_s : 'down'
      { name: name, status: status, version: raw[:version].is_a?(String) ? raw[:version].slice(0, 40) : nil,
        last_checked_at: raw[:last_checked_at] }
    end

    def check_sidekiq_worker(redis_ok, checked_iso)
      unless redis_ok && defined?(::Sidekiq::ProcessSet)
        return { name: 'omni-core-worker', status: 'down', version: nil, queue_latency_sec: nil, last_checked_at: checked_iso }
      end

      now_f = Time.current.to_f
      alive = ::Sidekiq::ProcessSet.new.any? { |proc_info| (now_f - proc_info['beat'].to_f) <= WORKER_HEARTBEAT_TTL_SEC }
      latency = defined?(::Sidekiq::Queue) ? ::Sidekiq::Queue.all.map(&:latency).max&.to_f&.round(2) : nil
      { name: 'omni-core-worker', status: alive ? 'ok' : 'down',
        version: defined?(::Sidekiq::VERSION) ? ::Sidekiq::VERSION : nil,
        queue_latency_sec: latency, last_checked_at: checked_iso }
    rescue StandardError
      { name: 'omni-core-worker', status: 'down', version: nil, queue_latency_sec: nil, last_checked_at: checked_iso }
    end

    def build_ai_worker(ai_probe, worker_probe, checked_iso)
      if ai_probe[:status] == 'not_installed'
        return { name: 'omni-ai-worker', status: 'not_installed', version: nil,
                 queue_latency_sec: nil, missing_queues: [], last_checked_at: checked_iso }
      end

      body = worker_probe[:body].is_a?(Hash) ? worker_probe[:body] : {}
      latency, missing, issue = body.values_at('queue_latency_sec', 'missing_queues', 'voice_engine_issue')
      { name: 'omni-ai-worker', version: ai_probe[:version], last_checked_at: checked_iso,
        status: worker_probe[:status] == 'ok' && body['status'] == 'ok' ? 'ok' : 'down',
        queue_latency_sec: latency.is_a?(Numeric) ? latency.to_f.round(2) : nil,
        missing_queues: missing.is_a?(Array) ? missing.map(&:to_s) : [],
        voice_engine_issue: issue.is_a?(String) ? issue : nil }
    end
  end
end
