# frozen_string_literal: true

# A jsonb column whose secret values are encrypted while the other keys stay open to SQL.
# Deterministic, so an equal secret can still be matched in the database. Values written
# before encryption are read as they are.
class EncryptedJsonKeys < ActiveRecord::Type::Json
  def self.cipher
    @cipher ||= ActiveRecord::Encryption::EncryptedAttributeType.new(
      scheme: ActiveRecord::Encryption::Scheme.new(deterministic: true)
    )
  end

  # The ways a value may be stored: still in clear, or encrypted.
  def self.stored_forms(value)
    return [value] if value.blank? || !Chatwoot.encryption_configured?

    [value, cipher.serialize(value)]
  end

  def initialize(*keys)
    super()
    @keys = keys.map(&:to_s)
  end

  def type
    :jsonb
  end

  def deserialize(value)
    transform(super, :deserialize)
  end

  def serialize(value)
    super(transform(value, :serialize))
  end

  private

  def transform(value, direction)
    return value unless value.is_a?(Hash)

    value.to_h do |key, item|
      secret = @keys.include?(key.to_s) && item.is_a?(String) && item.present?
      [key, secret ? self.class.cipher.public_send(direction, item) : item]
    end
  end
end
