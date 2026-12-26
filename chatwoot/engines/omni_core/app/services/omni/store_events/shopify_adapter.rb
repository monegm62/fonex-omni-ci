# frozen_string_literal: true

module Omni
  module StoreEvents
    # https://shopify.dev/docs/apps/build/webhooks/subscribe/https
    # https://shopify.dev/docs/api/webhooks/latest
    class ShopifyAdapter < BaseAdapter
      TOPICS = {
        'orders/create' => 'order_placed', 'orders/fulfilled' => 'order_shipped', 'orders/cancelled' => 'order_cancelled'
      }.freeze

      def valid?(secret) = same?(Base64.strict_encode64(hmac(secret)), header('X-Shopify-Hmac-Sha256'))

      def topic = header('X-Shopify-Topic')

      def event(body)
        case topic
        when *TOPICS.keys then order(body)
        when 'fulfillments/create' then fulfillment(body)
        when 'fulfillment_events/create' then fulfillment_event(body)
        when 'checkouts/create', 'checkouts/update' then checkout(body)
        else { 'type' => topic.presence || 'unknown' }
        end
      end

      private

      def sent_at(_body) = time(header('X-Shopify-Triggered-At'))

      def order(body)
        fulfillment = Array(body['fulfillments']).last || {}
        person(body).merge(money(body), tracking(fulfillment), status_time(body, fulfillment), {
                             'type' => TOPICS[topic], 'order_ref' => body['id']&.to_s, 'order_number' => body['name'],
                             'cart_ref' => body['checkout_token'], 'items' => items(body['line_items'])
                           })
      end

      # The time of the status, never of the last edit (updated_at).
      def status_time(body, fulfillment)
        field = { 'order_placed' => body['created_at'], 'order_shipped' => fulfillment['created_at'],
                  'order_cancelled' => body['cancelled_at'] }.fetch(TOPICS[topic])
        reached = time(field)
        { 'occurred_at' => reached, 'old_order' => (old_order(time(body['created_at'])) unless reached) }
      end

      def checkout(body)
        type = body['completed_at'].present? ? 'cart_completed' : 'abandoned_cart'
        person(body).merge(money(body), {
                             'type' => type, 'cart_ref' => body['token'], 'cart_link' => body['abandoned_checkout_url'],
                             'items' => items(body['line_items']), 'occurred_at' => time(body['updated_at'] || body['created_at']),
                             'old_order' => old_order(time(body['created_at']))
                           })
      end

      # Carries the order's id and the tracking; the customer comes from the order's earlier events.
      def fulfillment(body)
        to = body['destination'] || {}
        tracking(body).merge(
          'type' => 'order_shipped', 'order_ref' => body['order_id']&.to_s, 'order_number' => body['name'].to_s[/\A[^.]+/],
          'shipping_phone' => to['phone'], 'name' => to['name'], 'occurred_at' => time(body['created_at'])
        )
      end

      def fulfillment_event(body)
        type = body['status'] == 'delivered' ? 'order_delivered' : "fulfillment_#{body['status']}"
        { 'type' => type, 'order_ref' => body['order_id']&.to_s, 'occurred_at' => time(body['happened_at']) }
      end

      def person(body)
        customer = body['customer'] || {}
        shipping = body['shipping_address'] || {}
        billing = body['billing_address'] || {}
        {
          # The buyer's own numbers first: a gift is shipped to somebody who never dealt with the shop.
          'phone' => first_of(body['phone'], customer['phone'], billing['phone'], shipping['phone']),
          'email' => first_of(body['email'], customer['email']),
          'name' => full_name(customer['first_name'], customer['last_name']) || shipping['name'],
          'language' => body['customer_locale']
        }
      end

      def money(body) = { 'total' => body['total_price'], 'currency' => body['currency'] }

      def tracking(source)
        { 'tracking_number' => source['tracking_number'], 'tracking_link' => source['tracking_url'] }
      end
    end
  end
end
