# frozen_string_literal: true

module Omni
  module StoreEvents
    # https://docs.salla.dev/421119m0 (webhooks, signature) and https://docs.salla.dev/433804m0 (order payloads)
    # https://docs.salla.dev/api-5394139 (abandoned cart fields)
    class SallaAdapter < BaseAdapter
      EVENTS = {
        'order.created' => 'order_placed', 'order.shipment.created' => 'order_shipped',
        'order.cancelled' => 'order_cancelled', 'abandoned.cart' => 'abandoned_cart',
        'abandoned.cart.purchased' => 'cart_completed'
      }.freeze
      STATUSES = { 'shipped' => 'order_shipped', 'delivered' => 'order_delivered', 'canceled' => 'order_cancelled' }.freeze

      def valid?(secret) = same?(OpenSSL::HMAC.hexdigest('SHA256', secret, @raw), header('X-Salla-Signature'))

      def event(body, status_map = {})
        name = body['event'].to_s
        data = body['data'] || {}
        details = name.start_with?('abandoned.cart') ? cart_fields(data) : order_fields(name, data)
        common(data['order'] || data, data).merge(details)
                                           .merge('type' => type_of(name, data, status_map), 'occurred_at' => time(body['created_at']),
                                                  'old_order' => (old_order(created_at(data)) unless name.start_with?('abandoned')))
      end

      private

      def sent_at(body) = time(body['created_at'])

      # Salla states no time for a status, so the order's own date bounds it.
      def created_at(data)
        date = (data['order'] || data)['date']
        time(date.is_a?(Hash) ? date['date'] : date)
      end

      def type_of(name, data, status_map)
        return EVENTS.fetch(name, name.presence || 'unknown') unless name == 'order.status.updated'

        status = data['status'] || {}
        keys = [status.dig('customized', 'slug'), status['slug'], status.dig('customized', 'name'), status['name']]
        keys.compact_blank.lazy.filter_map { |key| mapped(key, status_map, STATUSES) }.first || "status_#{status['slug']}"
      end

      def common(order, data)
        customer = order['customer'] || data['customer'] || {}
        amount = order.dig('amounts', 'total') || order['total'] || {}
        {
          'phone' => phone(customer), 'email' => customer['email'],
          'name' => full_name(customer['first_name'], customer['last_name']) || customer['name'],
          'total' => amount['amount'], 'currency' => amount['currency'] || order['currency'],
          'items' => items(order['items'])
        }
      end

      # "mobile" comes without the country code, which is in "mobile_code".
      def phone(customer)
        mobile = customer['mobile'].to_s
        return nil if mobile.blank?

        code = customer['mobile_code'].to_s
        code.present? && !mobile.start_with?('+', code) ? "#{code}#{mobile.delete_prefix('0')}" : mobile
      end

      def cart_fields(data)
        { 'cart_ref' => data['id']&.to_s, 'cart_link' => data['checkout_url'] }
      end

      def order_fields(name, data)
        order = data['order'] || data
        # A shipment names its order in order_id; its own id is the shipment's.
        ref = name.start_with?('order.shipment') ? data['order_id'] || order['id'] : order['id']
        shipment = Array(data['shipments']).last || data.dig('shipping', 'shipment') || data
        {
          'order_ref' => ref&.to_s, 'order_number' => (order['reference_id'] || data['reference_id'])&.to_s,
          'tracking_number' => first_of(shipment['tracking_number'], shipment['shipping_number']),
          'tracking_link' => shipment['tracking_link']
        }
      end
    end
  end
end
