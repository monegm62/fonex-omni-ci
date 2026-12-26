# frozen_string_literal: true

module Omni
  module PublicApi
    # config/public_api/openapi.yml is not only documentation: which permission a call needs, which
    # fields it takes and how long they may be are read from it, so the two can never differ.
    class Contract
      PATH = Omni::Engine.root.join('config/public_api/openapi.yml')
      VERBS = %w[get post put patch delete].freeze
      IDEMPOTENCY_HEADER = 'Idempotency-Key'

      Operation = Struct.new(:id, :verb, :path, :permission, :query, :body, :idempotent, keyword_init: true)

      class << self
        def document
          @document ||= YAML.safe_load_file(PATH, aliases: true).freeze
        end

        # Operations by operationId: "<controller>_<action>".
        def operations
          @operations ||= document['paths'].flat_map do |path, item|
            item.slice(*VERBS).map { |verb, spec| build(path, verb, spec, Array(item['parameters'])) }
          end.index_by(&:id)
        end

        def operation(id)
          operations.fetch(id)
        end

        private

        def build(path, verb, spec, shared)
          parameters = (shared + Array(spec['parameters'])).map { |parameter| resolve(parameter) }
          query = parameters.select { |p| p['in'] == 'query' }.to_h { |p| [p['name'], p['schema']] }
          Operation.new(
            id: spec.fetch('operationId'), verb: verb, path: path, permission: spec.fetch('x-permission'),
            query: { 'type' => 'object', 'additionalProperties' => false, 'properties' => query },
            body: spec.dig('requestBody', 'content', 'application/json', 'schema'),
            idempotent: parameters.any? { |p| p['name'] == IDEMPOTENCY_HEADER }
          )
        end

        def resolve(parameter)
          parameter.key?('$ref') ? document.dig(*parameter['$ref'].delete_prefix('#/').split('/')) : parameter
        end
      end
    end
  end
end
