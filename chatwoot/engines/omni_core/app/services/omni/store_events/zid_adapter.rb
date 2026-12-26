# frozen_string_literal: true

module Omni
  module StoreEvents
    # https://zid.sa/en/partners/developers/blog/webhooks-guide/ and .../blog/app-security/ (Basic auth, events)
    # https://share.apidog.com/apidoc/docs-site/613905/get-abandoned-cart-details (abandoned cart fields)
    # Zid signs nothing: the webhook is created with our user name and password. Its body does not name the
    # event, so each webhook's address does (?event=order.create).
    # shortcut: the order's field names are not on a page we could read; check them against a real test order.
    class ZidAdapter < BaseAdapter
      STATUSES = { 'indelivery' => 'order_shipped', 'delivered' => 'order_delivered', 'cancelled' => 'order_cancelled' }.freeze

      def valid?(secret)
        same?("Basic #{Base64.strict_encode64("#{Omni::StoreConnection::BASIC_USER}:#{secret}")}", header('Authorization'))
      end

      def topic = @query['event'].to_s

      def event(body, status_map = {})
        data = body['abandoned_cart'] || body['order'] || body['data'] || body
        case topic
        when 'abandoned_cart.created' then cart(data).merge('type' => 'abandoned_cart')
        when 'abandoned_cart.completed' then cart(data).merge('type' => 'cart_completed')
        when 'order.create' then order(data).merge('type' => 'order_placed')
        when 'order.status.update' then order(data).merge('type' => status_type(data, status_map))
        else { 'type' => topic.presence || 'unknown' }
        end
      end

      private

      def status_type(data, status_map)
        status = data['order_status'] || data['status']
        code = status.is_a?(Hash) ? status['code'] : status
        mapped(code, status_map, STATUSES) || "status_#{code}"
      end

      # A new order's time is its creation. A status change states none, so the creation date bounds it.
      def status_time(data)
        created = time(data['created_at'])
        return { 'occurred_at' => created } if topic == 'order.create'

        { 'occurred_at' => time(data['updated_at']), 'old_order' => old_order(created) }
      end

      def cart(data)
        {
          'cart_ref' => data['id']&.to_s, 'cart_link' => data['url'], 'phone' => data['customer_mobile'],
          'email' => data['customer_email'], 'name' => data['customer_name'], 'total' => data['cart_total'],
          'items' => items(data['products']), 'occurred_at' => time(data['updated_at'] || data['created_at']),
          'old_order' => old_order(time(data['created_at']))
        }
      end

      def order(data)
        customer = data['customer'] || {}
        tracking = data.dig('shipping', 'method', 'tracking') || data['tracking'] || {}
        {
          'order_ref' => data['id']&.to_s, 'order_number' => first_of(data['code'], data['id']),
          'phone' => first_of(customer['mobile'], customer['phone']), 'email' => customer['email'], 'name' => customer['name'],
          'total' => data['order_total'], 'currency' => data['currency_code'], 'items' => items(data['products']),
          'tracking_number' => tracking['number'], 'tracking_link' => tracking['url']
        }.merge(status_time(data))
      end
    end
  end
end
