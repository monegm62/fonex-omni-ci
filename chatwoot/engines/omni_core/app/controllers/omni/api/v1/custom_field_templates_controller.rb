# frozen_string_literal: true

module Omni
  module Api
    module V1
      class CustomFieldTemplatesController < BaseController
        before_action -> { require_role!('admin') }, only: %i[create update destroy]
        before_action -> { require_role!('agent') }, only: %i[index show]

        rescue_from Omni::CustomFieldTemplateService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def index
          templates = service.list(entity_type: params[:entity_type], active: params[:active], query: params[:q])
          render json: { templates: templates.map { |t| service.serialize(t) } }
        end

        def show
          template = Omni::CustomFieldTemplate.for_account(current_workspace.id).includes(:field_definitions).find(params[:id])
          render json: { template: service.serialize(template) }
        end

        def create
          template = service.create!(permitted_params)
          render json: { template: service.serialize(template) }, status: :created
        end

        def update
          template = Omni::CustomFieldTemplate.for_account(current_workspace.id).find(params[:id])
          updated = service.update!(template, permitted_params)
          render json: { template: service.serialize(updated) }
        end

        def destroy
          template = Omni::CustomFieldTemplate.for_account(current_workspace.id).find(params[:id])
          service.destroy!(template)
          head :no_content
        end

        private

        def service
          @service ||= Omni::CustomFieldTemplateService.new(
            account: current_workspace, user: current_omni_user, request: request
          )
        end

        def permitted_params
          params.permit(
            :name, :description, :entity_type, :active,
            fields: [:field_key, :label, :label_ar, :field_type, :required, :placeholder, :default_value, :position, { options: [] }]
          ).to_h.deep_symbolize_keys
        end
      end
    end
  end
end
