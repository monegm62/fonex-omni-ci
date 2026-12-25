# frozen_string_literal: true

module Omni
  # The owner's writes (create a workspace, invite its Admin) per token and hour.
  module InstallationThrottle
    PATTERN = %r{\A/api/omni/v1/installation/}

    def self.register!
      return unless defined?(::Rack::Attack)

      ::Rack::Attack.throttle('omni/installation/user', limit: ->(_req) { ENV.fetch('OMNI_RATE_LIMIT_INSTALLATION', '30').to_i },
                                                        period: 1.hour) do |req|
        Omni::RackAttack.send(:bearer_or_ip_bucket_key, req) if req.post? && PATTERN.match?(req.path)
      end
    end
  end
end
