# frozen_string_literal: true

module Omni
  module Api
    module V1
      class FaqsController < BaseController
        before_action -> { require_role!('supervisor') }, only: %i[create update destroy import]
        before_action -> { require_role!('agent') }, only: %i[export]

        rescue_from Omni::FaqImportService::ValidationError do |e|
          render json: { error: 'unprocessable_entity', message: e.message }, status: :unprocessable_entity
        end

        def index
          lang = params[:language].presence || 'en'
          rel = faq_service.list(language: lang, query: params[:q], category: params[:category], active: params[:active])
          page = [params[:page].to_i, 1].max
          per_page = (params[:per_page].presence || 25).to_i.clamp(1, 50)
          items = rel.offset((page - 1) * per_page).limit(per_page)
          languages, counts = faq_service.languages_and_counts

          render json: {
            faqs: items.map { |f| faq_service.serialize(f) },
            languages: languages,
            counts_by_language: counts,
            meta: { total: rel.count, page: page, per_page: per_page }
          }
        end

        def show
          faq = Omni::Faq.for_account(current_workspace.id).find(params[:id])
          render json: { faq: faq_service.serialize(faq) }
        end

        def create
          faq = faq_service.create!(permitted_params)
          render json: { faq: faq_service.serialize(faq) }, status: :created
        end

        def update
          faq = Omni::Faq.for_account(current_workspace.id).find(params[:id])
          updated = faq_service.update!(faq, permitted_params)
          render json: { faq: faq_service.serialize(updated) }
        end

        def destroy
          faq = Omni::Faq.for_account(current_workspace.id).find(params[:id])
          faq_service.destroy!(faq)
          head :no_content
        end

        def import
          result = Omni::FaqImportService.new(
            account: current_workspace, user: current_omni_user, request: request
          ).import!(
            file: params[:file],
            default_language: params[:language].presence || 'en',
            on_duplicate: params[:on_duplicate].presence || 'skip',
            dry_run: ActiveModel::Type::Boolean.new.cast(params[:dry_run]) || false
          )
          render json: result
        end

        def export
          result = faq_service.export(
            language: params[:language], query: params[:q],
            format: params[:export_format].presence || 'csv'
          )
          response.set_header('X-Omni-Export-Truncated', result[:truncated].to_s)
          response.set_header('X-Omni-Export-Limit', result[:limit].to_s)
          response.set_header('X-Omni-Export-Total', result[:total].to_s)
          send_data result[:content], filename: result[:filename], type: result[:content_type], disposition: 'attachment'
        end

        private

        def faq_service
          @faq_service ||= Omni::FaqService.new(
            account: current_workspace, user: current_omni_user, request: request
          )
        end

        def permitted_params
          params.permit(:language, :title, :answer, :category, :position, :active).to_h.symbolize_keys
        end
      end
    end
  end
end
