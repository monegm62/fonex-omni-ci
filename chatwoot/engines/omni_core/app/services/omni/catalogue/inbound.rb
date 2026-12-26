# frozen_string_literal: true

module Omni
  module Catalogue
    # A cart (webhook type `order`) and the product a question is about (context.referred_product):
    # bounded, kept on the message, and written as text so lists, flows and the AI Agent read it.
    module Inbound
      SHOWN = 100
      # A real cart is far smaller; beyond this no total is claimed.
      COUNTED = 500
      TEXT_LINES = 30
      NOTE_LIMIT = 1024
      ID_LIMIT = 100
      MAX_NUMBER = 10**12
      WORDS = {
        'en' => { order: 'Order', total: 'Total', product: 'Product' },
        'ar' => { order: 'طلب', total: 'الإجمالي', product: 'منتج' }
      }.freeze

      module_function

      def order(message)
        raw = hash(message[:order])
        lines = raw[:product_items].is_a?(Array) ? raw[:product_items] : []
        items = lines.first(COUNTED).filter_map { |line| item(hash(line)) }
        total, currency = total_of(items) if lines.size <= COUNTED && items.size == lines.size
        {
          'catalog_id' => short(raw[:catalog_id]), 'items' => items.first(SHOWN),
          'more' => [lines.size - SHOWN, 0].max, 'total' => total, 'currency' => currency,
          'note' => raw[:text].to_s.first(NOTE_LIMIT).presence
        }.compact
      end

      # Meta sends this with a typed question; on other types it would push the caption or title out.
      def referred(message)
        return unless message[:type] == 'text'

        product = hash(hash(message[:context])[:referred_product])
        retailer_id = short(product[:product_retailer_id])
        return unless retailer_id

        { 'catalog_id' => short(product[:catalog_id]), 'retailer_id' => retailer_id,
          'question' => message.dig(:text, :body).to_s }.compact
      end

      def order_text(card, locale)
        words = words_for(locale)
        lines = card['items'].first(TEXT_LINES).map do |line|
          price = [line['price'], line['currency']].compact.join(' ').presence
          ["• #{line['retailer_id']} × #{line['quantity'] || '?'}", price].compact.join(' — ')
        end
        hidden = card['items'].size - lines.size + card['more'].to_i
        lines << "+#{hidden}" if hidden.positive?
        lines << "#{words[:total]}: #{card['total']} #{card['currency']}".strip if card['total']
        [words[:order], *lines, card['note']].compact.join("\n")
      end

      def question_text(card, locale)
        [card['question'].presence, "#{words_for(locale)[:product]}: #{card['retailer_id']}"].compact.join("\n")
      end

      def words_for(locale)
        WORDS.fetch(locale.to_s.split(/[-_]/).first, WORDS['en'])
      end

      def hash(value)
        value.respond_to?(:key?) ? value.to_h.with_indifferent_access : {}.with_indifferent_access
      end

      def short(value)
        value.is_a?(String) || value.is_a?(Numeric) ? value.to_s.first(ID_LIMIT).presence : nil
      end

      def item(line)
        retailer_id = short(line[:product_retailer_id])
        return unless retailer_id

        quantity = number(line[:quantity])
        { 'retailer_id' => retailer_id, 'quantity' => quantity&.frac&.zero? ? quantity.to_i : nil,
          'price' => number(line[:item_price]) && line[:item_price].to_s,
          'currency' => line[:currency].is_a?(String) ? line[:currency].first(8) : nil }.compact
      end

      # A finite, non-negative number of a believable size, or nil.
      def number(value)
        return unless value.is_a?(Numeric) || value.to_s.match?(/\A\d{1,13}(\.\d{1,6})?\z/)

        amount = BigDecimal(value.to_s)
        amount if amount.finite? && amount >= 0 && amount < MAX_NUMBER
      rescue ArgumentError, TypeError
        nil
      end

      # Meta sends no total: it is the sum of its own prices, only when every line has one in one currency.
      def total_of(items)
        return if items.empty? || items.any? { |line| !line['price'] || !line['quantity'] }

        currencies = items.pluck('currency').uniq
        return if currencies.size != 1

        sum = items.sum(BigDecimal(0)) { |line| BigDecimal(line['price']) * line['quantity'] }
        [sum.to_s('F').delete_suffix('.0'), currencies.first]
      end

      private_class_method :hash, :short, :item, :number, :total_of
    end
  end
end
