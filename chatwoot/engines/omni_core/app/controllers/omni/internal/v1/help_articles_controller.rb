# frozen_string_literal: true

module Omni
  module Internal
    module V1
      # What omni-ai's help centre knowledge source holds: only what a customer may read, so an
      # article for the team can never reach an answer.
      class HelpArticlesController < BaseController
        MAX = 500

        def index
          rows = Omni::HelpArticle.for_account(service_account_id).for_customers
                                  .where('id > ?', params[:after_id].to_i).order(:id).limit(MAX + 1).to_a
          page = rows.first(MAX)
          render json: { articles: page.map { |a| article_row(a) }, next: (page.last.id if rows.size > MAX) }
        end

        private

        def article_row(article)
          { id: article.id, language: article.language, title: article.title, text: article.body_text,
            url: public_base && "#{public_base}/a/#{article.id}" }
        end

        # The AI quotes the address to customers, so it needs the domain.
        def public_base
          return @public_base if defined?(@public_base)

          path = Omni::HelpCenter.for(service_account_id).path
          @public_base = path && "#{ENV.fetch('FRONTEND_URL', '').chomp('/')}#{path}"
        end
      end
    end
  end
end
