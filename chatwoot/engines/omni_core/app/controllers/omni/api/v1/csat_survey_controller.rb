# frozen_string_literal: true

module Omni
  module Api
    module V1
      # The page behind the two links of the e-mail survey. Opening it records nothing (mail
      # scanners open links); only the button does. It shows no customer data.
      class CsatSurveyController < ActionController::Base
        # No session and no cookie: the signed token in the form is what authorizes the write.
        skip_forgery_protection

        before_action :load_survey

        def show
          render_page(choice: params[:choice])
        end

        def update
          return ask_for_agent if params[:agent].present?

          response = Omni::Csat::AnswerRecorder.new(@survey).record!(params[:choice], comment: params[:comment])
          return render_page(choice: params[:choice]) unless response

          render_page(rated: params[:choice], commented: params.key?(:comment), agent: Omni::Csat::AgentRequest.open?(@survey.reload))
        end

        private

        def ask_for_agent
          return render_page(rated: params[:choice], commented: true) unless Omni::Csat::AgentRequest.call(@survey)

          setting = Omni::WorkspaceSetting.find_by!(account_id: @survey.account_id)
          words = setting.resolved_auto_reply_texts[@locale] || Omni::AutoReplyTexts::DEFAULTS[@locale]
          render_page(notice: words['handover'].presence || @texts[:thanks])
        end

        def load_survey
          @survey = Omni::Csat.message_for_token(params[:token])
          locale = @survey ? Omni::Csat.locale_of(@survey) : request.headers['Accept-Language'].to_s
          @locale = locale.start_with?('ar') ? 'ar' : 'en'
          @texts = Omni::Csat.texts(@locale)
          response.headers['Cache-Control'] = 'no-store'
          response.headers['Referrer-Policy'] = 'no-referrer'
          render_page(expired: true, status: :not_found) unless @survey
        end

        def render_page(status: :ok, **state)
          render html: Omni::Csat::Page.new(@texts, @locale, params[:token]).html(**state), status: status
        end
      end
    end
  end
end
