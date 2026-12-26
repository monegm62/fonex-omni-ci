# frozen_string_literal: true

module Omni
  # Manages Custom Field Templates and ordered field definitions for contacts and tickets (🟡 5).
  # Deactivating/deleting templates or changing types preserves existing JSONB custom_attributes.
  class CustomFieldTemplateService
    class ValidationError < StandardError; end

    def initialize(account:, user:, request: nil)
      @account = account
      @user = user
      @request = request
    end

    def list(entity_type: nil, active: nil, query: nil)
      rel = Omni::CustomFieldTemplate.for_account(@account.id).includes(:field_definitions).order(created_at: :desc)
      rel = rel.where(entity_type: entity_type.to_s) if entity_type.present?
      rel = rel.where(active: ActiveModel::Type::Boolean.new.cast(active)) if !active.nil? && active != ''
      if query.present?
        pattern = "%#{ActiveRecord::Base.sanitize_sql_like(query.to_s.strip)}%"
        rel = rel.where(Omni::CustomFieldTemplate.arel_table[:name].matches(pattern))
      end
      rel
    end

    def create!(params)
      ActiveRecord::Base.transaction do
        template = Omni::CustomFieldTemplate.create!(
          account: @account,
          name: params[:name],
          description: params[:description].to_s,
          entity_type: params[:entity_type],
          active: params.key?(:active) ? ActiveModel::Type::Boolean.new.cast(params[:active]) : true,
          created_by_user_id: @user.id
        )
        sync_definitions!(template, params[:fields])
        record_audit!('custom_field_template.created', template)
        template.reload
      end
    end

    def update!(template, params)
      ActiveRecord::Base.transaction do
        updates = {}
        updates[:name] = params[:name] if params.key?(:name)
        updates[:description] = params[:description].to_s if params.key?(:description)
        updates[:active] = ActiveModel::Type::Boolean.new.cast(params[:active]) if params.key?(:active)
        if params.key?(:entity_type) && params[:entity_type].to_s != template.entity_type
          raise ValidationError, 'entity_type cannot be changed after template creation'
        end

        template.update!(updates) if updates.any?
        sync_definitions!(template, params[:fields]) if params.key?(:fields)
        record_audit!('custom_field_template.updated', template)
        template.reload
      end
    end

    def destroy!(template)
      meta = { name: template.name, entity_type: template.entity_type }
      tid = template.id
      template.destroy!
      Omni::AuditLog.record!(
        action: 'custom_field_template.deleted', actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Omni::CustomFieldTemplate', target_id: tid, metadata: meta, request: @request
      )
    end

    def serialize(template)
      {
        id: template.id,
        name: template.name,
        description: template.description,
        entity_type: template.entity_type,
        active: template.active?,
        fields_count: template.field_definitions.size,
        fields: template.field_definitions.sort_by { |f| [f.position, f.id] }.map { |f| serialize_field(f) },
        created_at: template.created_at.iso8601,
        updated_at: template.updated_at.iso8601
      }
    end

    private

    def sync_definitions!(template, raw_fields)
      fields = Array(raw_fields).map { |f| f.respond_to?(:to_h) ? f.to_h.deep_symbolize_keys : {} }
      keys = fields.map { |f| f[:field_key].to_s.strip.downcase }
      raise ValidationError, 'Duplicate field keys inside template' if keys.uniq.size != keys.size

      existing_by_key = template.field_definitions.index_by(&:field_key)
      template.field_definitions.where.not(field_key: keys).destroy_all
      fields.each_with_index { |field_params, idx| upsert_definition!(template, existing_by_key, field_params, idx) }
    end

    def upsert_definition!(template, existing_by_key, field_params, idx)
      key = field_params[:field_key].to_s.strip.downcase
      record = existing_by_key[key] || template.field_definitions.new(account: @account, entity_type: template.entity_type)
      record.assign_attributes(definition_attributes(template, field_params, key, idx))
      record.save!
    end

    def definition_attributes(template, field_params, key, idx)
      {
        entity_type: template.entity_type,
        field_key: key,
        label: field_params[:label],
        label_ar: field_params[:label_ar].to_s,
        field_type: field_params[:field_type],
        required: ActiveModel::Type::Boolean.new.cast(field_params[:required]) || false,
        options: Array(field_params[:options]),
        placeholder: field_params[:placeholder].to_s,
        default_value: field_params[:default_value].presence,
        position: field_params[:position].present? ? field_params[:position].to_i : idx
      }
    end

    def serialize_field(defn)
      {
        id: defn.id,
        field_key: defn.field_key,
        label: defn.label,
        label_ar: defn.label_ar,
        field_type: defn.field_type,
        required: defn.required?,
        options: defn.options,
        placeholder: defn.placeholder,
        default_value: defn.default_value,
        position: defn.position
      }
    end

    def record_audit!(action, template)
      Omni::AuditLog.record!(
        action: action, actor_user_id: @user.id, account_id: @account.id,
        target_type: 'Omni::CustomFieldTemplate', target_id: template.id,
        metadata: { name: template.name, entity_type: template.entity_type, active: template.active? },
        request: @request
      )
    end
  end
end
