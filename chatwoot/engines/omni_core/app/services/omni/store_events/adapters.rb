# frozen_string_literal: true

module Omni
  module StoreEvents
    module Adapters
      BY_PLATFORM = {
        'shopify' => 'ShopifyAdapter', 'woocommerce' => 'WoocommerceAdapter', 'salla' => 'SallaAdapter',
        'zid' => 'ZidAdapter', 'generic' => 'GenericAdapter'
      }.freeze
      # These read the company's own mapping of statuses.
      WITH_STATUSES = %w[woocommerce salla zid].freeze

      def self.for(connection, headers:, raw:, query:)
        Omni::StoreEvents.const_get(BY_PLATFORM.fetch(connection.platform)).new(headers: headers, raw: raw, query: query)
      end

      def self.event(adapter, connection, body)
        return adapter.event(body, connection.status_map) if WITH_STATUSES.include?(connection.platform)

        adapter.event(body)
      end
    end
  end
end
