# frozen_string_literal: true

module Omni
  module Catalogue
    # A message the agent sends: checked against Meta's limits and the catalogue, stored with a
    # readable text, and turned into the Cloud API payload when it is sent.
    class Outbound
      KEY = 'omni_catalogue'
      MAX_PRODUCTS = 30
      MAX_SECTIONS = 10
      TITLE_LIMIT = 24
      BODY_LIMIT = 1024
      RETAILER_ID_LIMIT = 100

      def initialize(config)
        raise Error.new('disabled', 'The product catalogue is switched off for this channel') unless Omni::Catalogue.enabled?(config)

        @config = config
        @settings = Omni::Catalogue.settings(config)
      end

      # [content, content_attributes] of the message to create.
      def build(params)
        data = params[:kind].to_s == 'catalogue' ? full_catalogue(params) : products(params)
        [text_of(data), { KEY => data }]
      end

      def self.payload(data, catalog_id)
        body = data['body'].present? ? { body: { text: data['body'] } } : {}
        case data['kind']
        when 'catalogue'
          { type: 'catalog_message', **body, action: { name: 'catalog_message' } }
        when 'product'
          { type: 'product', **body,
            action: { catalog_id: catalog_id, product_retailer_id: data['sections'][0]['items'][0]['retailer_id'] } }
        else
          sections = data['sections'].map do |section|
            { title: section['title'], product_items: section['items'].map { |item| { product_retailer_id: item['retailer_id'] } } }
          end
          { type: 'product_list', header: { type: 'text', text: data['header'] }, **body,
            action: { catalog_id: catalog_id, sections: sections } }
        end
      end

      private

      def full_catalogue(params)
        { 'kind' => 'catalogue', 'catalog_id' => @settings['catalog_id'], 'body' => required(params[:body], 'body') }
      end

      def products(params)
        sections = read_sections(params[:sections])
        ids = sections.flat_map { |section| section['ids'] }
        kind = ids.size == 1 ? 'product' : 'products'
        header = kind == 'products' ? required(params[:header].presence || @settings['header_text'], 'header', HEADER_LIMIT) : nil
        { 'kind' => kind, 'catalog_id' => @settings['catalog_id'],
          'body' => kind == 'products' ? required(params[:body], 'body') : limited(params[:body], BODY_LIMIT),
          'header' => header, 'sections' => titled(sections, header, found(ids)) }.compact
      end

      def read_sections(raw)
        seen = {}
        sections = Array(raw.is_a?(Array) ? raw : nil).grep(Hash).filter_map do |section|
          ids = Array(section['retailer_ids']).map(&:to_s).compact_blank.reject { |id| seen.key?(id) }.uniq
          ids.each { |id| seen[id] = true }
          { 'title' => limited(section['title'], TITLE_LIMIT), 'ids' => ids } if ids.any?
        end
        raise Error.new('no_products', 'Choose at least one product') if sections.empty?
        raise Error.new('too_many_sections', 'At most 10 sections') if sections.size > MAX_SECTIONS
        raise Error.new('too_many_products', 'At most 30 products') if seen.size > MAX_PRODUCTS
        raise Error.new('too_long', 'A retailer id is too long') if seen.keys.any? { |id| id.length > RETAILER_ID_LIMIT }

        sections
      end

      def found(ids)
        held = ProductSearch.new(@config).by_retailer_ids(ids).index_by { |product| product['retailer_id'] }
        missing = ids.reject { |id| held.key?(id) }
        raise Error.new('not_in_catalog', "Not in the Meta catalogue: #{missing.join(', ')}") if missing.any?

        held
      end

      # Meta wants a title on every section; a single one may borrow the header.
      def titled(sections, header, held)
        sections.map do |section|
          title = section['title']
          if title.blank? && header
            raise Error.new('section_title_required', 'Give every section a title') if sections.size > 1

            title = header.first(TITLE_LIMIT)
          end
          items = section['ids'].map { |id| ProductSearch.serialize(held[id]).stringify_keys.compact }
          { 'title' => title.presence, 'items' => items }.compact
        end
      end

      def required(value, name, limit = BODY_LIMIT)
        limited(value, limit).presence || raise(Error.new("#{name}_required", "The #{name} text is required"))
      end

      def limited(value, limit)
        text = value.to_s.strip
        raise Error.new('too_long', "Text is longer than #{limit} characters") if text.length > limit

        text
      end

      def text_of(data)
        lines = Array(data['sections']).flat_map { |section| section['items'] }.map do |item|
          "• #{item['name'].presence || item['retailer_id']} — #{Omni::Catalogue.price_text(item['price'], item['currency'])}"
        end
        [data['body'].presence, *lines].compact.join("\n")
      end
    end

    # Meta's price as it came; the currency is added only when the price is a bare number.
    def self.price_text(price, currency)
      price.to_s.match?(/\A\d+(\.\d+)?\z/) ? "#{price} #{currency}".strip : price.to_s
    end
  end
end
