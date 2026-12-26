# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The public help centre: no account, no cookie, no script. It shows only published articles
      # marked for customers, of the one workspace the address names, and no author.
      class HelpPagesController < ActionController::Base
        TEXTS = {
          'en' => {
            title: 'Help center', search: 'Search articles', go: 'Search', question: 'Was this article helpful?', yes: 'Yes',
            no: 'No', thanks: 'Thanks for your feedback', comment: 'Comment (optional)', empty: 'No articles found.',
            missing: 'Page not found', related: 'Related articles', other: 'العربية', previous: 'Previous', next: 'Next'
          },
          'ar' => {
            title: 'مركز المساعدة', search: 'البحث في المقالات', go: 'بحث', question: 'هل كان هذا المقال مفيدًا؟', yes: 'نعم',
            no: 'لا', thanks: 'شكرًا على ملاحظاتك', comment: 'تعليق (اختياري)', empty: 'لا توجد مقالات.',
            missing: 'لم يتم العثور على الصفحة', related: 'المقالات ذات الصلة', other: 'English', previous: 'السابق', next: 'التالي'
          }
        }.freeze
        LOGO_PATH = '/api/omni/v1/business-info/logo?'
        PER_PAGE = 500
        PAPER = '#F8FAFC'
        # Nothing is downloaded: the first one that the reader's device has, each with Arabic letters.
        FONTS = '"IBM Plex Sans Arabic","Segoe UI",Tahoma,"Geeza Pro","Noto Sans Arabic",sans-serif'

        skip_forgery_protection
        layout 'omni/help'
        before_action :load_center

        def index
          @categories = Omni::HelpCategory.for_account(@center.account_id).ordered.to_a
          @page = query(:page).to_i.clamp(1, 10_000)
          rows = index_page
          @more = rows.size > PER_PAGE
          @articles = rows.first(PER_PAGE).group_by(&:category_id)
          render_page 'index'
        end

        def search
          @query = query(:q).delete("\u0000").strip.first(100)
          @results = @query.blank? ? [] : listed.where(language: @language).search(@query).order(views: :desc).limit(30).to_a
          Omni::HelpSearchMiss.record(@center.account_id, 'public', @query) if @results.empty?
          render_page 'search'
        end

        def show
          @article = readable.find_by(id: params[:id])
          return not_found unless @article

          use_language(@article.language)
          @thanks = query(:thanks).present?
          @translation = @article.translations.merge(readable).first
          @related = listed.where(language: @language, category_id: @article.category_id).where.not(id: @article.id)
                           .order(views: :desc).limit(5).to_a
          render_page 'show'
        end

        def vote
          article = readable.find_by(id: params[:id])
          return not_found unless article

          record_vote(article) if %w[yes no].include?(params[:helpful])
          redirect_to "#{@center.path}/a/#{article.id}?thanks=1", status: :see_other
        end

        private

        # GET actions read the address only: Rails also reads a GET body, and the cache key is the address.
        def query(name)
          request.query_parameters[name.to_s].to_s
        end

        # In the order of the page, so a category continues on the next one.
        def index_page
          listed.where(language: @language).left_joins(:category)
                .order(Omni::HelpCategory.arel_table[:position].asc.nulls_last, :category_id, :title, :id)
                .offset((@page - 1) * PER_PAGE).limit(PER_PAGE + 1).to_a
        end

        def record_vote(article)
          Omni::HelpVote.create!(account_id: @center.account_id, article_id: article.id, helpful: params[:helpful] == 'yes',
                                 comment: params[:comment].to_s.delete("\u0000").strip.first(Omni::HelpVote::MAX_COMMENT))
        end

        def load_center
          @center = Omni::HelpCenter.find_by(slug: params[:slug].to_s.delete("\u0000"), enabled: true)
          @center = nil unless @center && ::Account.find_by(id: @center.account_id)&.active?
          use_language(query(:lang))
          return not_found unless @center

          load_branding(Omni::WorkspaceSetting.find_by(account_id: @center.account_id) || Omni::WorkspaceSetting.new)
        end

        def load_branding(setting)
          use_language(query(:lang).presence || setting.resolved_language_settings[:default_locale])
          branding = setting.resolved_branding
          @color = branding['primary_color']
          @logo = branding['workspace_logo_url'].to_s
          @logo = nil unless @logo.start_with?(LOGO_PATH)
        end

        def use_language(code)
          @language = TEXTS.key?(code.to_s) ? code.to_s : 'en'
          @texts = TEXTS[@language]
        end

        def readable
          Omni::HelpArticle.for_account(@center.account_id).for_customers
        end

        # Lists need no bodies.
        def listed
          readable.select(:id, :title, :category_id)
        end

        def render_page(name, status: :ok)
          @style = style
          response.set_header('Content-Security-Policy',
                              "default-src 'none'; img-src 'self'; style-src 'sha256-#{Digest::SHA256.base64digest(@style)}'; " \
                              "form-action 'self'; base-uri 'none'; frame-ancestors 'none'")
          response.set_header('X-Content-Type-Options', 'nosniff')
          # A 404 is cached too, briefly: it has to replace the copy of a page that was taken away.
          expires_in(status == :ok ? 1.minute : 10.seconds, public: true)
          render "omni/help/#{name}", status: status
        end

        def not_found
          render_page 'missing', status: :not_found
        end

        def style
          color = @color.to_s.match?(/\A#\h{6}\z/) ? @color : '#1B2559'
          text = Omni::ReadableColour.on(color)
          link = Omni::ReadableColour.ink(color, PAPER)
          "body{font-family:#{FONTS};margin:0;background:#{PAPER};color:#111827;line-height:1.7}" \
            "header{background:#{color};color:#{text};padding:16px 24px;display:flex;gap:12px;align-items:center;flex-wrap:wrap}" \
            "header a{color:#{text};text-decoration:none}" \
            'header img{height:36px;background:#fff;border-radius:6px;padding:2px}' \
            'header .lang{margin-inline-start:auto}main{max-width:760px;margin:auto;padding:24px}' \
            "a{color:#{link}}article img{max-width:100%;height:auto}table{border-collapse:collapse;display:block;overflow-x:auto}" \
            'td,th{border:1px solid #cbd5e1;padding:6px 10px;text-align:start}pre{overflow-x:auto;background:#eef2f7;padding:12px}' \
            'input,textarea,button{font:inherit;padding:8px 12px;border:1px solid #cbd5e1;border-radius:8px;background:#fff}' \
            '.unseen{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}' \
            'input[type=search]{width:70%}textarea{width:100%;box-sizing:border-box;margin:8px 0}button{cursor:pointer}'
        end
      end
    end
  end
end
