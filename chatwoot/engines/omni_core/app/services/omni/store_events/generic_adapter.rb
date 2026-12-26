# frozen_string_literal: true

module Omni
  module StoreEvents
    # Any other shop system (Magento without an extension, a home-made shop, a script). The body is ours:
    # docs/store-events-webhook.md. Signed as X-Omni-Signature: sha256=HMAC(secret, "<timestamp>.<body>").
    class GenericAdapter < BaseAdapter
      MAX_AGE = 5.minutes

      def valid?(secret)
        stamp = header('X-Omni-Timestamp')
        stamp.match?(/\A\d+\z/) &&
          same?("sha256=#{OpenSSL::HMAC.hexdigest('SHA256', secret, "#{stamp}.#{@raw}")}", header('X-Omni-Signature'))
      end

      def dedupe_key(body)
        id = body['event_id'].to_s
        Digest::SHA256.hexdigest(id.present? ? "id\n#{id}" : @raw)
      end

      def event(body)
        customer = body['customer'].is_a?(Hash) ? body['customer'] : {}
        {
          'type' => body['type'].to_s.presence || 'unknown',
          'order_ref' => body['order_id']&.to_s, 'order_number' => first_of(body['order_number'], body['order_id']),
          'cart_ref' => body['cart_id']&.to_s, 'phone' => customer['phone'], 'email' => customer['email'],
          'name' => customer['name'], 'language' => body['language'], 'items' => items(body['items']),
          'total' => body['total'], 'currency' => body['currency'], 'tracking_number' => body['tracking_number'],
          'tracking_link' => body['tracking_url'], 'cart_link' => body['cart_url'], 'occurred_at' => time(body['occurred_at'])
        }
      end

      private

      def sent_at(_body) = Time.zone.at(header('X-Omni-Timestamp').to_i)
    end
  end
end
