# frozen_string_literal: true

require 'date'
require 'uri'

module Omni
  # Validates and merges custom_attributes against active Omni::CustomFieldTemplate definitions (🟡 5).
  # - Ignores and preserves unknown keys (e.g., Chatwoot or widget pre-chat attributes).
  # - Enforces `required` on create across all active fields, and on update ONLY for submitted keys.
  class CustomFieldValueValidator
    class ValidationError < StandardError; end

    EMAIL_REGEX = /\A[^@\s]+@[^@\s]+\.[^@\s]+\z/
    PHONE_REGEX = /\A\+?[0-9\-\s()]{6,22}\z/

    def initialize(account:, entity_type:)
      @account = account
      @entity_type = entity_type.to_s
    end

    def validate_and_merge!(existing:, incoming:, mode: :create)
      base = existing.is_a?(Hash) ? existing.deep_stringify_keys : {}
      submitted = incoming.is_a?(Hash) ? incoming.deep_stringify_keys : {}
      merged = base.merge(submitted)

      definitions = active_definitions
      return merged if definitions.empty?

      errors = []
      definitions.each do |defn|
        key = defn.field_key
        next if mode == :update && (!submitted.key?(key) || submitted[key] == base[key])

        raw_value = merged[key]
        check_required(defn, raw_value, errors)
        next if raw_value.nil? || raw_value == '' || raw_value == []

        merged[key] = coerce_and_validate_type(defn, raw_value, errors)
      end

      raise ValidationError, errors.join('; ') if errors.any?

      merged
    end

    private

    def active_definitions
      Omni::CustomFieldDefinition
        .joins(:template)
        .where(account_id: @account.id, entity_type: @entity_type)
        .merge(Omni::CustomFieldTemplate.active)
        .ordered
        .to_a
    end

    def check_required(defn, value, errors)
      return unless defn.required?
      return unless blank_value?(defn, value)

      errors << "#{defn.label} (#{defn.field_key}) is required"
    end

    def blank_value?(defn, value)
      return value.nil? if defn.field_type == 'checkbox'

      value.nil? || value == '' || value == []
    end

    def coerce_and_validate_type(defn, value, errors)
      case defn.field_type
      when 'number' then validate_number(defn, value, errors)
      when 'date' then validate_date(defn, value, errors)
      when 'select' then validate_select(defn, value, errors)
      when 'multiselect' then validate_multiselect(defn, value, errors)
      when 'checkbox' then ActiveModel::Type::Boolean.new.cast(value)
      when 'email' then validate_pattern(defn, value, EMAIL_REGEX, 'must be a valid email', errors)
      when 'phone' then validate_pattern(defn, value, PHONE_REGEX, 'must be a valid phone number', errors)
      when 'url' then validate_url(defn, value, errors)
      else value.to_s
      end
    end

    def validate_number(defn, value, errors)
      Float(value.to_s)
    rescue ArgumentError, TypeError
      errors << "#{defn.label} must be a valid number"
      value
    end

    def validate_date(defn, value, errors)
      Date.iso8601(value.to_s).iso8601
    rescue Date::Error
      errors << "#{defn.label} must be a valid YYYY-MM-DD date"
      value
    end

    def validate_select(defn, value, errors)
      str = value.to_s
      errors << "#{defn.label} must be one of: #{defn.options.join(', ')}" unless defn.options.include?(str)
      str
    end

    def validate_multiselect(defn, value, errors)
      arr = Array(value).map(&:to_s).reject(&:blank?).uniq
      invalid = arr - defn.options
      errors << "#{defn.label} contains invalid choices: #{invalid.join(', ')}" if invalid.any?
      arr
    end

    def validate_pattern(defn, value, regex, msg, errors)
      str = value.to_s.strip
      errors << "#{defn.label} #{msg}" unless regex.match?(str)
      str
    end

    def validate_url(defn, value, errors)
      str = value.to_s.strip
      uri = URI.parse(str)
      errors << "#{defn.label} must be a valid http(s) URL" unless %w[http https].include?(uri.scheme) && uri.host.present?
      str
    rescue URI::InvalidURIError
      errors << "#{defn.label} must be a valid http(s) URL"
      str
    end
  end
end
