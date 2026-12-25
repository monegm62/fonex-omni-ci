# frozen_string_literal: true

module Omni
  module Catalogue
    # The Graph API calls of a catalogue, with the channel's own access token. Documentation:
    # developers.facebook.com (Cloud API catalogs, product_catalogs, products, commerce settings).
    class MetaClient
      TIMEOUT = 8
      # Meta's codes for a token that lacks the permission.
      PERMISSION_CODES = [3, 10, 200, 190, 294].freeze
      FIELDS = 'retailer_id,name,price,currency,availability'

      def initialize(channel)
        @channel = channel
        @config = channel.provider_config
      end

      def linked_catalogs
        Array(get("#{@config['business_account_id']}/product_catalogs")['data'])
      end

      # nil when Meta does not know it, or will not show it to this token.
      def catalog(id)
        get(id, fields: 'id,name')
      rescue Error => e
        raise if e.code == 'unreachable'

        nil
      end

      def products(catalog_id, filter: nil, limit: 30)
        query = { fields: FIELDS, limit: limit }
        query[:filter] = filter.to_json if filter
        Array(get("#{catalog_id}/products", query)['data']).grep(Hash)
      end

      def cart_enabled
        row = Array(get("#{@config['phone_number_id']}/whatsapp_commerce_settings")['data']).first
        row.is_a?(Hash) ? row['is_cart_enabled'] : nil
      rescue Error
        nil # Only shown on the settings card; connecting does not depend on it.
      end

      def switch_cart(enabled)
        call(:post, "#{@config['phone_number_id']}/whatsapp_commerce_settings", is_cart_enabled: enabled)
      end

      private

      def get(path, query = {})
        call(:get, path, query)
      end

      def call(verb, path, query = {})
        base = ENV.fetch('WHATSAPP_CLOUD_BASE_URL', 'https://graph.facebook.com')
        options = { headers: { 'Authorization' => "Bearer #{@config['api_key']}" }, timeout: TIMEOUT, follow_redirects: false }
        options[:query] = query if query.present?
        response = HTTParty.public_send(verb, "#{base}/#{MetaGraph.version}/#{path}", options)
        body = response.parsed_response
        return body if response.success? && body.is_a?(Hash) && body['error'].blank?

        refuse!(body)
      rescue SocketError, SystemCallError, Timeout::Error, IOError, OpenSSL::SSL::SSLError, JSON::ParserError
        raise Error.new('unreachable', 'Meta did not answer; try again')
      end

      def refuse!(body)
        error = body.is_a?(Hash) && body['error'].is_a?(Hash) ? body['error'] : {}
        code = error['code'].to_i
        Omni::WhatsappTokenAlert.call(@channel) if code == 190
        if PERMISSION_CODES.include?(code)
          raise Error.new('no_permission',
                          "The channel's access token needs the catalog_management and whatsapp_business_management permissions")
        end

        raise Error.new('meta_error', "Meta refused: #{error['message'].to_s.first(200).presence || 'unknown error'}")
      end
    end
  end
end
