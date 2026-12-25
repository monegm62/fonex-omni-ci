# frozen_string_literal: true

module Omni
  # Where Meta reaches this server: META_WEBHOOK_BASE_URL when only the webhook paths are published,
  # else the site's own address. The one place that variable is read.
  module MetaWebhookAddress
    def self.base(site_url = ENV.fetch('FRONTEND_URL', nil))
      ENV.fetch('META_WEBHOOK_BASE_URL', '').strip.chomp('/').presence || site_url
    end
  end
end
