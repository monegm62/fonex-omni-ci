# frozen_string_literal: true

module Omni
  class CustomFieldDefinition < ApplicationRecord
    self.table_name = 'omni.custom_field_definitions'

    FIELD_TYPES = %w[text textarea number date select multiselect checkbox url email phone].freeze
    FIELD_KEY_REGEX = /\A[a-z][a-z0-9_]{0,79}\z/
    RESERVED_KEYS = {
      'contact' => %w[
        id account_id name middle_name last_name email phone_number identifier
        country country_code city location gender age preferred_language
        preferred_locale tags labels company_id company_name company_domain
        blocked contact_type created_at updated_at last_activity_at
        fullname full_name emailaddress email_address phonenumber message
      ].freeze,
      'ticket' => %w[
        id account_id ticket_number display_number subject description
        description_html ticket_type priority status inbox_id workgroup_id
        assignee_id contact_id conversation_id created_by_user_id due_at
        category tags created_at updated_at
      ].freeze
    }.freeze

    belongs_to :account, class_name: '::Account'
    belongs_to :template, class_name: 'Omni::CustomFieldTemplate', inverse_of: :field_definitions

    before_validation :normalize_fields

    validates :entity_type, presence: true, inclusion: { in: Omni::CustomFieldTemplate::ENTITY_TYPES }
    validates :field_key, presence: true, format: { with: FIELD_KEY_REGEX },
                          uniqueness: { scope: %i[account_id entity_type] }
    validates :label, presence: true, length: { maximum: 120 }
    validates :label_ar, length: { maximum: 120 }
    validates :field_type, presence: true, inclusion: { in: FIELD_TYPES }
    validates :placeholder, length: { maximum: 160 }
    validate :key_not_reserved_or_conflicting
    validate :options_required_for_choice_types

    scope :for_account, ->(account_id) { where(account_id: account_id) }
    scope :ordered, -> { order(:position, :id) }

    private

    def normalize_fields
      self.entity_type = template&.entity_type.presence || entity_type.to_s.strip.downcase
      self.account_id ||= template&.account_id
      self.field_key = field_key.to_s.strip.downcase
      self.field_type = field_type.to_s.strip.downcase
      normalize_text_and_options
    end

    def normalize_text_and_options
      self.label = label.to_s.strip
      self.label_ar = label_ar.to_s.strip
      self.placeholder = placeholder.to_s.strip
      self.options = Array(options).map { |o| o.to_s.strip }.reject(&:blank?).uniq
    end

    def key_not_reserved_or_conflicting
      return if field_key.blank? || entity_type.blank?

      if RESERVED_KEYS.fetch(entity_type, []).include?(field_key)
        errors.add(:field_key, 'is reserved and cannot be used as a custom field key')
        return
      end

      return unless entity_type == 'contact' && account_id.present?

      check_chatwoot_contact_attribute_conflicts
      check_webchat_prechat_conflicts
    end

    def check_chatwoot_contact_attribute_conflicts
      tbl = ::CustomAttributeDefinition.arel_table
      conflict = ::CustomAttributeDefinition.where(account_id: account_id, attribute_model: :contact_attribute)
                                            .where(tbl[:attribute_key].lower.eq(field_key))
                                            .exists?
      errors.add(:field_key, 'conflicts with an existing Chatwoot contact attribute definition') if conflict
    end

    def check_webchat_prechat_conflicts
      prechat_keys = ::Channel::WebWidget.where(account_id: account_id).pluck(:pre_chat_form_options).flat_map do |opts|
        Array(opts.is_a?(Hash) ? opts['pre_chat_fields'] : nil).filter_map { |f| f['name'].to_s.strip.downcase.presence }
      end
      return unless prechat_keys.include?(field_key)

      errors.add(:field_key, 'conflicts with a webchat pre-chat form field')
    end

    def options_required_for_choice_types
      return unless %w[select multiselect].include?(field_type)
      return if options.is_a?(Array) && options.any?

      errors.add(:options, 'must include at least one choice for select or multiselect fields')
    end
  end
end
