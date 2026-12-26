# frozen_string_literal: true

module Omni
  module PublicApi
    # Reads the query and the body of one call, strictly: a field the contract does not name is refused,
    # never ignored, so nobody can set more than the contract offers.
    class Input
      MAX_DEPTH = 6
      MAX_DETAILS = 20
      CODES = { 'schema' => 'unknown', 'not' => 'not_allowed', 'enum' => 'not_allowed',
                'pattern' => 'invalid', 'format' => 'invalid' }.freeze

      def initialize(operation)
        @operation = operation
      end

      def query(raw)
        data = raw.to_h { |name, value| [name, number?(name) && value.to_s.match?(/\A\d{1,18}\z/) ? value.to_i : value] }
        check!(@operation.query, data)
      end

      def body(raw)
        text = raw.dup.force_encoding(Encoding::UTF_8)
        data = text.valid_encoding? ? JSON.parse(text, max_nesting: MAX_DEPTH) : nil
        raise JSON::ParserError if data.nil? || null_byte?(data)

        check!(@operation.body, data)
      rescue JSON::ParserError
        raise Error.new('invalid_json', 'The body is not valid JSON', status: :bad_request)
      end

      private

      def number?(name)
        @operation.query.dig('properties', name, 'type') == 'integer'
      end

      def check!(schema, data)
        errors = JSONSchemer.schema(schema.merge('components' => Contract.document['components'])).validate(data).first(MAX_DETAILS)
        return data if errors.empty?

        details = errors.flat_map { |error| describe(error) }.uniq
        raise Error.new('invalid_request', 'Some fields are not valid', status: :unprocessable_entity, details: details)
      end

      def describe(error)
        field = error['data_pointer'].delete_prefix('/').tr('/', '.')
        missing = error.dig('details', 'missing_keys')
        return missing.map { |key| { field: [field.presence, key].compact.join('.'), code: 'required' } } if missing

        [{ field: field.presence || 'body', code: CODES.fetch(error['type'], error['type'].underscore) }]
      end

      # PostgreSQL has no text with a null character.
      def null_byte?(data)
        case data
        when String then data.include?("\0")
        when Array then data.any? { |item| null_byte?(item) }
        when Hash then data.any? { |key, value| null_byte?(key) || null_byte?(value) }
        end
      end
    end
  end
end
