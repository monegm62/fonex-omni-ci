# frozen_string_literal: true

module Omni
  # Limits of the public help pages: all of them, and tighter for searching and voting.
  module HelpRackAttack
    PREFIX = '/api/omni/help/'

    def self.register!
      {
        'omni/help/ip' => ['OMNI_RATE_LIMIT_HELP_PAGES', 240, ->(_req) { true }],
        'omni/help/search/ip' => ['OMNI_RATE_LIMIT_HELP_SEARCH', 30, ->(req) { req.GET.key?('q') }],
        'omni/help/votes/ip' => ['OMNI_RATE_LIMIT_HELP_VOTES', 10, lambda(&:post?)]
      }.each do |name, (setting, default, wanted)|
        ::Rack::Attack.throttle(name, limit: ->(_req) { ENV.fetch(setting, default).to_i }, period: 1.minute) do |req|
          req.remote_ip if req.path.start_with?(PREFIX) && wanted.call(req)
        end
      end
    end
  end
end
