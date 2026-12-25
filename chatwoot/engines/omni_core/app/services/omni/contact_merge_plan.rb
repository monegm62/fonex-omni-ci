# frozen_string_literal: true

module Omni
  # What the surviving contact looks like after a merge, field by field. The preview and the merge
  # read the same plan, so the window shows what will happen.
  # Outcomes: kept, filled, also_kept (the second value stays visible), lost (only the record has it).
  class ContactMergePlan
    FILL_COLUMNS = %w[name middle_name last_name email phone_number identifier company_id].freeze
    # A second value of these stays on the contact, in additional_attributes.
    ALSO_KEPT = { 'phone_number' => 'other_phone_numbers', 'email' => 'other_emails', 'identifier' => 'other_identifiers' }.freeze

    attr_reader :keep, :other

    def initialize(keep:, other:)
      @keep = keep
      @other = other
      @identities = Omni::ContactIdentities.new(account: keep.account)
    end

    def attributes
      FILL_COLUMNS.to_h { |column| [column, filled(keep[column], other[column])] }.merge(
        'additional_attributes' => additional_attributes,
        'custom_attributes' => fill(keep.custom_attributes, other.custom_attributes),
        'blocked' => keep.blocked || other.blocked,
        'contact_type' => [keep, other].map(&:contact_type).max_by { |type| ::Contact.contact_types[type] },
        'last_activity_at' => [keep.last_activity_at, other.last_activity_at].compact.max
      )
    end

    def fields
      columns = %w[name email phone_number identifier].map { |key| field(key, keep[key], other[key]) }
      columns + hash_fields('', keep.additional_attributes, other.additional_attributes, except: ALSO_KEPT.values) +
        hash_fields('custom.', keep.custom_attributes, other.custom_attributes)
    end

    private

    def empty?(value)
      value.nil? || value == '' || value == {} || value == []
    end

    def filled(mine, theirs)
      empty?(mine) ? theirs : mine
    end

    def fill(mine, theirs)
      (theirs || {}).merge(mine || {}) do |_key, their_value, my_value|
        next fill(my_value, their_value) if my_value.is_a?(Hash) && their_value.is_a?(Hash)

        filled(my_value, their_value)
      end
    end

    def additional_attributes
      merged = fill(keep.additional_attributes, other.additional_attributes)
      ALSO_KEPT.each do |column, list|
        values = [keep, other].flat_map { |record| Array(record.additional_attributes[list]) }
        values << other[column] if second_value?(column, keep[column], other[column])
        merged[list] = values.uniq if values.any?
      end
      merged
    end

    def second_value?(column, mine, theirs)
      return false if empty?(mine) || empty?(theirs)
      return mine.to_s.casecmp(theirs.to_s) != 0 unless column == 'phone_number'

      (@identities.normalize(mine) || mine) != (@identities.normalize(theirs) || theirs)
    end

    def hash_fields(prefix, mine, theirs, except: [])
      keys = ((mine || {}).keys | (theirs || {}).keys) - except
      keys.map { |key| field("#{prefix}#{key}", (mine || {})[key], (theirs || {})[key]) }
          .reject { |row| empty?(row[:keep]) && empty?(row[:other]) }
    end

    def field(key, mine, theirs)
      { key: key, keep: mine, other: theirs, result: filled(mine, theirs), outcome: outcome(key, mine, theirs) }
    end

    def outcome(key, mine, theirs)
      return 'filled' if empty?(mine) && !empty?(theirs)
      return 'kept' if empty?(theirs) || mine == theirs
      return 'lost' unless ALSO_KEPT.key?(key)

      second_value?(key, mine, theirs) ? 'also_kept' : 'kept'
    end
  end
end
