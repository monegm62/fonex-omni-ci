# frozen_string_literal: true

module Omni
  # One store that posts its events to us: its own address (token) and its own secret.
  class StoreConnection < ApplicationRecord
    self.table_name = 'omni.store_connections'

    PLATFORMS = %w[shopify woocommerce salla zid generic].freeze
    # These two show the signing key themselves; the Admin copies it here.
    PLATFORM_SECRET = %w[shopify salla].freeze
    MAPPABLE = %w[order_placed order_shipped order_delivered order_cancelled ignore].freeze
    BASIC_USER = 'fonex'

    belongs_to :account, class_name: '::Account'
    has_many :events, class_name: 'Omni::StoreEvent', dependent: nil

    validates :name, presence: true, length: { maximum: 100 }
    validates :platform, inclusion: { in: PLATFORMS }
    validates :token, :encrypted_secret, presence: true
    validate :validate_status_map

    before_validation(on: :create) { self.token ||= SecureRandom.urlsafe_base64(24) }

    def secret = Omni::SecretBox.decrypt_string(encrypted_secret)

    def secret=(value)
      self.encrypted_secret = value.present? ? Omni::SecretBox.encrypt_string(value) : nil
    end

    private

    def validate_status_map
      ok = status_map.is_a?(Hash) && status_map.size <= 50 &&
           status_map.all? { |key, value| key.to_s.length.between?(1, 100) && MAPPABLE.include?(value) }
      errors.add(:status_map, :status_map_invalid, message: 'is not valid') unless ok
    end
  end
end
