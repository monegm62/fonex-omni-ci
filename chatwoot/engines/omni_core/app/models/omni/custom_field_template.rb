# frozen_string_literal: true

module Omni
  class CustomFieldTemplate < ApplicationRecord
    self.table_name = 'omni.custom_field_templates'

    ENTITY_TYPES = %w[contact ticket].freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :created_by_user, class_name: '::User', optional: true
    has_many :field_definitions, class_name: 'Omni::CustomFieldDefinition', foreign_key: :template_id,
                                 dependent: :destroy, inverse_of: :template

    before_validation :normalize_fields

    validates :name, presence: true, length: { maximum: 120 }
    validates :entity_type, presence: true, inclusion: { in: ENTITY_TYPES }
    validate :unique_name_per_entity_type

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :active, -> { where(active: true) }

    private

    def normalize_fields
      self.name = name.to_s.strip
      self.description = description.to_s.strip
      self.entity_type = entity_type.to_s.strip.downcase
    end

    def unique_name_per_entity_type
      return if account_id.blank? || entity_type.blank? || name.blank?

      tbl = self.class.arel_table
      rel = self.class.for_account(account_id).where(entity_type: entity_type)
                .where(tbl[:name].lower.eq(name.downcase))
      rel = rel.where.not(id: id) if persisted?
      errors.add(:name, 'has already been taken for this entity type') if rel.exists?
    end
  end
end
