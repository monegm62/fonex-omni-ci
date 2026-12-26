# frozen_string_literal: true

module Omni
  module StoreEvents
    # https://developer.woocommerce.com/docs/apis/rest-api/v3/webhooks/
    # https://developer.woocommerce.com/docs/apis/rest-api/v3/orders/
    # WooCommerce has statuses, not "shipped" or "delivered" events, and no abandoned cart.
    class WoocommerceAdapter < BaseAdapter
      STATUSES = {
        'processing' => 'order_placed', 'on-hold' => 'order_placed', 'completed' => 'order_shipped',
        'shipped' => 'order_shipped', 'delivered' => 'order_delivered', 'cancelled' => 'order_cancelled'
      }.freeze
      TOPICS = %w[order.created order.updated].freeze

      def valid?(secret) = same?(Base64.strict_encode64(hmac(secret)), header('X-WC-Webhook-Signature'))

      # Sent when the webhook is saved: form data with no signature.
      def ping? = @raw.match?(/\Awebhook_id=\d+\z/)

      def topic = header('X-WC-Webhook-Topic')

      def event(body, status_map = {})
        return { 'type' => topic.presence || 'unknown' } unless TOPICS.include?(topic)

        billing = body['billing'] || {}
        type = mapped(body['status'], status_map, STATUSES) || "status_#{body['status']}"
        status_time(type, body).merge(
          'type' => type,
          'order_ref' => body['id']&.to_s, 'order_number' => body['number']&.to_s,
          'phone' => billing['phone'], 'email' => billing['email'],
          'name' => full_name(billing['first_name'], billing['last_name']),
          'total' => body['total'], 'currency' => body['currency'], 'items' => items(body['line_items'])
        )
      end

      private

      # The time of the status itself. date_modified changes with every edit, a bulk one included.
      def status_time(type, body)
        created = utc(body['date_created_gmt'])
        reached = case type
                  when 'order_placed' then created
                  when 'order_shipped' then (utc(body['date_completed_gmt']) if body['status'] == 'completed')
                  end
        { 'occurred_at' => reached, 'old_order' => (old_order(created) unless reached) }
      end

      def utc(value) = value.present? ? time("#{value.to_s.delete_suffix('Z')}Z") : nil
    end
  end
end
