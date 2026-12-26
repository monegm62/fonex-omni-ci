# frozen_string_literal: true

module Omni
  module PublicApi
    # The custom fields an Admin defined for contacts or tickets: the only ones the public API reads or sets.
    module Fields
      module_function

      def keys(account_id, entity)
        Omni::CustomFieldDefinition.joins(:template).where(account_id: account_id, entity_type: entity)
                                   .merge(Omni::CustomFieldTemplate.active).pluck(:field_key)
      end

      def check!(account_id, entity, given)
        unknown = (given || {}).keys - keys(account_id, entity)
        raise Error.invalid("custom_attributes.#{unknown.first}", 'unknown') if unknown.any?
      end
    end
  end
end
