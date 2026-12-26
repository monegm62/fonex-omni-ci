# frozen_string_literal: true

module Omni
  # Where Meta reaches this server: META_WEBHOOK_BASE_URL when only the webhook paths are published,
  # else the site's own address. The one place that variable is read.
  module MetaWebhookAddress
    LOCAL_SUFFIXES = %w[.local .localhost .test .lan .internal].freeze

    def self.base(site_url = ENV.fetch('FRONTEND_URL', nil))
      ENV.fetch('META_WEBHOOK_BASE_URL', '').strip.chomp('/').presence || site_url
    end

    # Whether Meta can reach it at all: https, and not a private address or a local name.
    def self.public?
      url = URI.parse(base.to_s)
      url.is_a?(URI::HTTPS) && public_host?(url.hostname.to_s)
    rescue URI::InvalidURIError
      false
    end

    def self.public_host?(host)
      address = IPAddr.new(host)
      !(address.private? || address.loopback? || address.link_local? || address.to_i.zero?)
    rescue IPAddr::InvalidAddressError
      host.include?('.') && !host.end_with?(*LOCAL_SUFFIXES)
    end
    private_class_method :public_host?
  end
end
