# frozen_string_literal: true

module Omni
  module Api
    module V1
      class HelpCategoriesController < HelpBaseController
        before_action -> { require_role!('supervisor') }, only: %i[create update destroy]

        def index
          render json: { categories: categories.ordered.map { |c| serialize(c) } }
        end

        def create
          category = categories.create!(permitted)
          audit!('help_category.created', category, name: category.name)
          render json: { category: serialize(category) }, status: :created
        end

        def update
          category = categories.find(params[:id])
          category.update!(permitted)
          audit!('help_category.updated', category, name: category.name)
          render json: { category: serialize(category) }
        end

        def destroy
          category = categories.find(params[:id])
          category.destroy!
          audit!('help_category.deleted', category, name: category.name)
          head :no_content
        end

        private

        def categories
          Omni::HelpCategory.for_account(current_workspace.id)
        end

        def permitted
          params.permit(:name, :name_ar, :position).to_h
        end

        def serialize(category)
          category.slice(:id, :name, :name_ar, :position)
        end
      end
    end
  end
end
