# frozen_string_literal: true

module Omni
  module Api
    module V1
      class HelpArticlesController < HelpBaseController
        MAX_IMAGE_BYTES = 2 * 1024 * 1024
        IMAGE_MAGIC = {
          'image/png' => "\x89PNG\r\n\x1a\n".b, 'image/jpeg' => "\xFF\xD8\xFF".b, 'image/gif' => 'GIF8'.b, 'image/webp' => 'RIFF'.b
        }.freeze

        LIST_COLUMNS = %i[id account_id title language audience status category_id updated_at].freeze

        before_action -> { require_role!('supervisor') }, only: %i[create update destroy versions restore upload_image from_faq]

        def index
          rel = filtered
          page = [params[:page].to_i, 1].max
          per_page = (params[:per_page].presence || 25).to_i.clamp(1, 50)
          items = rel.select(*LIST_COLUMNS).offset((page - 1) * per_page).limit(per_page).to_a
          Omni::HelpSearchMiss.record(current_workspace.id, 'agent', params[:q]) if params[:q].present? && page == 1 && items.empty?
          render json: { articles: items.map { |a| summary(a) }, meta: { total: rel.count, page: page, per_page: per_page } }
        end

        def show
          render json: { article: full(readable.find(params[:id])) }
        end

        def create
          article = articles.new(created_by_user: current_omni_user, language: 'en')
          if params[:translation_of_id].present?
            source = articles.find(params[:translation_of_id])
            article.assign_attributes(translation_group: source.translation_group, category_id: source.category_id,
                                      audience: source.audience)
          end
          save!(article) { 'help_article.created' }
          render json: { article: full(article) }, status: :created
        end

        def update
          article = articles.find(params[:id])
          was = article.status
          action = { %w[draft published] => 'help_article.published', %w[published draft] => 'help_article.unpublished' }
          save!(article) { action.fetch([was, article.status], 'help_article.updated') }
          render json: { article: full(article) }
        end

        def destroy
          article = articles.find(params[:id])
          article.destroy!
          audit!('help_article.deleted', article, title: article.title, language: article.language)
          head :no_content
        end

        def versions
          rows = articles.find(params[:id]).versions.includes(:user).order(id: :desc)
          render json: {
            versions: rows.map { |v| { id: v.id, title: v.title, body_html: v.body_html, at: v.created_at.iso8601, by: v.user&.name } }
          }
        end

        def restore
          article = articles.find(params[:id])
          version = article.versions.find(params[:version_id])
          article.update!(title: version.title, body_html: version.body_html, updated_by_user: current_omni_user)
          audit!('help_article.restored', article, version_id: version.id)
          render json: { article: full(article) }
        end

        def upload_image
          bytes = params[:file].respond_to?(:read) ? params[:file].read(MAX_IMAGE_BYTES + 1).to_s.b : ''
          type = image_type(bytes)
          return invalid('Only PNG, JPEG, GIF and WebP images are allowed') unless type
          return invalid('Image must be 2 MB or smaller') if bytes.bytesize > MAX_IMAGE_BYTES

          blob = ActiveStorage::Blob.create_and_upload!(
            # The daily clean-up finds these by their key.
            key: "omnihelp#{SecureRandom.base36(28)}",
            io: StringIO.new(bytes), filename: "help-image.#{type.split('/').last}", content_type: type, identify: false,
            metadata: { omni_purpose: 'help_image', omni_account_id: current_workspace.id }
          )
          render json: { url: Omni::HelpHtml.image_url(blob) }, status: :created
        end

        # A new draft, for the team only, from an FAQ entry. The FAQ stays as it is.
        def from_faq
          faq = Omni::Faq.for_account(current_workspace.id).find(params[:faq_id])
          paragraphs = faq.answer.split(/\n{2,}/).map { |p| "<p>#{ERB::Util.html_escape(p).gsub("\n", '<br>')}</p>" }
          article = articles.create!(
            title: faq.title.truncate(200), body_html: paragraphs.join, created_by_user: current_omni_user,
            updated_by_user: current_omni_user, language: faq.language == 'ar' ? 'ar' : 'en'
          )
          audit!('help_article.created', article, from_faq_id: faq.id)
          render json: { article: full(article) }, status: :created
        end

        private

        def articles
          Omni::HelpArticle.for_account(current_workspace.id)
        end

        # A draft is the writers' business.
        def readable
          writer? ? articles : articles.published
        end

        def filtered
          rel = readable.includes(:category).order(updated_at: :desc, id: :desc)
          %i[language audience status category_id].each { |key| rel = rel.where(key => params[key]) if params[key].present? }
          params[:q].present? ? rel.search(params[:q]) : rel
        end

        def image_type(bytes)
          type = IMAGE_MAGIC.find { |_name, magic| bytes.start_with?(magic) }&.first
          type unless type == 'image/webp' && bytes[8, 4] != 'WEBP'
        end

        def save!(article)
          article.assign_attributes(params.permit(:title, :body_html, :category_id, :language, :audience, :status).to_h)
          changed = article.new_record? || article.changed?
          article.updated_by_user = current_omni_user if changed
          article.save!
          audit!(yield, article, title: article.title, language: article.language, audience: article.audience) if changed
        end

        def summary(article)
          public_path = "#{help_center.path}/a/#{article.id}" if help_center.path && article.for_customers?
          {
            id: article.id, title: article.title, language: article.language, audience: article.audience, status: article.status,
            category_id: article.category_id, category: article.category&.name_in(article.language),
            updated_at: article.updated_at.iso8601, public_path: public_path
          }
        end

        def full(article)
          summary(article).merge(
            body_html: article.body_html, body_text: article.body_text,
            author: article.created_by_user&.name, updated_by: article.updated_by_user&.name,
            translations: article.translations.merge(readable).map { |t| { id: t.id, language: t.language, title: t.title } }
          )
        end

        def invalid(message)
          render json: { error: 'unprocessable_entity', message: message }, status: :unprocessable_entity
        end
      end
    end
  end
end
