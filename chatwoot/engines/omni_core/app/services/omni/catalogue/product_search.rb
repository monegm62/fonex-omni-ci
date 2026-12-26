# frozen_string_literal: true

module Omni
  module Catalogue
    # What an agent can choose from: only products the Meta catalogue holds. The workspace's own
    # product search finds them when it has one (matched by retailer id = SKU), otherwise Meta's.
    class ProductSearch
      LIMIT = 30
      QUERY_LIMIT = 200

      def initialize(config)
        @client = MetaClient.new(Omni::Catalogue.channel_of!(config))
        @catalog_id = Omni::Catalogue.settings(config)['catalog_id']
        @account_id = config.account_id
      end

      def search(query, agent_desktop_only:)
        query = query.to_s.strip.first(QUERY_LIMIT)
        return result('catalog', @client.products(@catalog_id, limit: LIMIT)) if query.empty?

        found = own_search(query, agent_desktop_only)
        return result('workspace', by_retailer_ids(found)) if found

        contains = { 'i_contains' => query }
        result('catalog', @client.products(@catalog_id, filter: { 'or' => [{ 'name' => contains }, { 'retailer_id' => contains }] },
                                                        limit: LIMIT))
      end

      # In the order asked for; ids the catalogue does not hold are left out.
      def by_retailer_ids(ids)
        ids = ids.first(LIMIT)
        return [] if ids.empty?

        held = @client.products(@catalog_id, filter: { 'retailer_id' => { 'is_any' => ids } }, limit: LIMIT)
                      .index_by { |product| product['retailer_id'] }
        ids.filter_map { |id| held[id] }
      end

      def self.serialize(product)
        { retailer_id: product['retailer_id'].to_s, name: product['name'].to_s,
          price: product['price']&.to_s, currency: product['currency']&.to_s, availability: product['availability']&.to_s }
      end

      private

      # nil: the workspace has no product source this person may search, or omni-ai did not answer.
      def own_search(query, agent_desktop_only)
        answer = Omni::AiServiceClient.new.product_search(account_id: @account_id, query: query, agent_desktop_only: agent_desktop_only)
        answer['has_source'] == true ? Array(answer['retailer_ids']).map(&:to_s).compact_blank.uniq : nil
      rescue Omni::AiServiceClient::Error => e
        Rails.logger.warn("[Omni::Catalogue] product search of the workspace failed: #{e.message}")
        nil
      end

      def result(source, products)
        { source: source, products: products.map { |product| self.class.serialize(product) } }
      end
    end
  end
end
