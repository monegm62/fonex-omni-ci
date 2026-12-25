# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The public page's switch and address (Admin), and what readers did with the articles (Supervisor).
      class HelpCenterController < HelpBaseController
        TOP = 100

        before_action -> { require_role!('admin') }, only: %i[update]
        before_action -> { require_role!('supervisor') }, only: %i[reports]

        def show
          render json: { help_center: serialize }
        end

        def update
          help_center.update!(params.permit(:enabled, :slug, :title).to_h)
          audit!('help_center.updated', help_center, enabled: help_center.enabled, slug: help_center.slug)
          render json: { help_center: serialize }
        end

        def reports
          account = current_workspace.id
          votes = Omni::HelpVote.where(account_id: account)
          articles = Omni::HelpArticle.for_account(account).select(:id, :title, :language, :views)
                                      .order(views: :desc, id: :asc).limit(TOP).to_a
          counts = votes.where(article_id: articles.map(&:id)).group(:article_id, :helpful).count
          misses = Omni::HelpSearchMiss.where(account_id: account).order(hits: :desc, last_at: :desc).limit(TOP)
          comments = votes.where.not(comment: '').order(id: :desc).limit(TOP)
          render json: {
            articles: articles.map { |a| article_row(a, counts) },
            searches: misses.map { |m| { query: m.query, source: m.source, hits: m.hits } },
            comments: comments.map { |v| { article_id: v.article_id, helpful: v.helpful, comment: v.comment, at: v.created_at.iso8601 } }
          }
        end

        private

        def article_row(article, counts)
          { id: article.id, title: article.title, language: article.language, views: article.views,
            helpful: counts.fetch([article.id, true], 0), not_helpful: counts.fetch([article.id, false], 0) }
        end

        def serialize
          { enabled: help_center.enabled, slug: help_center.slug, title: help_center.title, public_path: help_center.path }
        end
      end
    end
  end
end
