# frozen_string_literal: true

module Omni
  module StoreEvents
    # What each platform does its own way: check the signature on the raw body, and turn the body into the
    # common event. Nothing outside the adapters knows a platform.
    class BaseAdapter
      MAX_AGE = 24.hours

      def initialize(headers:, raw:, query:)
        @headers = headers
        @raw = raw
        @query = query
      end

      # A platform's own "is this address alive" call: answered, never stored.
      def ping? = false

      # True when the platform states a time and it is too old (or in the future).
      def stale?(body)
        sent = sent_at(body)
        sent.present? && (sent < self.class::MAX_AGE.ago || sent > 10.minutes.from_now)
      end

      def dedupe_key(_body) = Digest::SHA256.hexdigest("#{topic}\n#{@raw}")

      def topic = nil

      # The common event, a hash with string keys. An unknown type keeps the platform's own name.
      def event(body)
        raise NotImplementedError
      end

      # The platform's status of an order, as one of our events.
      def mapped(status, status_map, defaults)
        key = status.to_s.strip.downcase
        chosen = status_map.transform_keys { |k| k.to_s.strip.downcase }[key] || defaults[key]
        chosen unless chosen == 'ignore'
      end

      private

      # True (else nil) when the status carries no time of its own and the order is not a recent one.
      def old_order(created) = (true if created && created < Omni::StoreEvents::Limits::FRESH_ORDER.ago)

      def header(name) = @headers[name].to_s

      def sent_at(_body) = nil

      def hmac(secret, data = @raw) = OpenSSL::HMAC.digest('SHA256', secret, data)

      def same?(expected, given)
        given.present? && ActiveSupport::SecurityUtils.secure_compare(expected, given)
      end

      def time(value)
        value.present? ? Time.zone.parse(value.to_s) : nil
      rescue ArgumentError
        nil
      end

      def items(list)
        Array(list).first(10).filter_map do |item|
          name = item['name'].presence || item['title'].presence
          { 'name' => name.to_s.truncate(120), 'quantity' => [item['quantity'].to_i, 1].max } if name
        end
      end

      def full_name(*parts) = parts.compact_blank.join(' ').presence

      def first_of(*values) = values.find(&:present?)&.to_s
    end
  end
end
