# frozen_string_literal: true

module Omni
  module Api
    module V1
      class ContactTagsController < BaseController
        before_action -> { require_role!('supervisor') }, except: %i[index]

        def index
          render json: { tags: service.list(query: params[:q]) }
        end

        def create
          tag = service.create!(permitted_params)
          render json: { tag: tag }, status: :created
        end

        def update
          label = current_workspace.labels.find(params[:id])
          tag = service.update!(label, permitted_params)
          render json: { tag: tag }
        end

        def destroy
          label = current_workspace.labels.find(params[:id])
          service.destroy!(label)
          head :no_content
        end

        private

        def service
          @service ||= Omni::ContactTagService.new(
            account: current_workspace, user: current_omni_user, request: request
          )
        end

        def permitted_params
          params.permit(:name, :title, :color, :description).to_h.symbolize_keys
        end
      end
    end
  end
end
